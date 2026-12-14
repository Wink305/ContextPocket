'use strict';

/**
 * context-capsule/v1 生成、预算与失效（3.9 M2 后半）
 *
 * Capsule 的卖点不是"多一份摘要"，而是三件事同时成立：
 *   1. 每条可引用内容都带 source-anchor/v1 锚点（没来源的文本连被引用都不行）；
 *   2. 双预算按 codepoint-v1 算，硬约束永不裁剪，被裁的逐条写进 omissions；
 *   3. 快照/图根/源哈希任一漂移就报 STALE_CAPSULE，绝不把旧上下文拼进新答案。
 *
 * 这里锁的就是这三条，外加"默认 pack 一字不变"这条回归线。
 */

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { assert, test, makeLinkedPocket, ROOT } = require('./harness');

const capsuleMod = require(path.join(ROOT, 'lib', 'context-capsule'));
const { buildContextPack } = require(path.join(ROOT, 'lib', 'context-pack'));
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const SERVER = path.join(ROOT, 'mcp-server.js');

const LONG_RED_LINE = '> 这条红线写得很长，用来把字节预算吃掉，确保后续区块必须被裁剪进 omissions 而不是静默消失。';

/** 往 absolute.md 追加真实 🔒 条目（模板里的 `T<n>` 占位符不算约束）。 */
function addRedLines(pocketDir, entries) {
  const file = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
  const blocks = entries.map((entry, index) => [
    '## 🔒 T' + (index + 1) + ' · ' + entry.gist,
    entry.body,
  ].join('\n'));
  fs.writeFileSync(file, base + '\n\n' + blocks.join('\n\n') + '\n', 'utf8');
}

function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI].concat(args), { cwd: ROOT, encoding: 'utf8' });
    return { status: 0, stdout };
  } catch (error) {
    return { status: error.status === undefined ? 1 : error.status, stdout: String(error.stdout || '') };
  }
}

function startServer(pocketDir) {
  const child = spawn(process.execPath, [SERVER], { cwd: pocketDir, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  const messages = [];
  const waiters = [];
  child.stdout.setEncoding('utf-8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (!line.trim()) continue;
      try {
        messages.push(JSON.parse(line));
      } catch (e) {
        messages.push({ parseError: line });
      }
      while (waiters.length && waiters[0].want <= messages.length) waiters.shift().resolve();
    }
  });
  return {
    child,
    messages,
    send(obj) { child.stdin.write(JSON.stringify(obj) + '\n'); },
    waitFor(count, timeoutMs = 20000) {
      if (messages.length >= count) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timed out waiting for ' + count + ' MCP message(s)')), timeoutMs);
        waiters.push({ want: count, resolve: () => { clearTimeout(timer); resolve(); } });
      });
    },
  };
}

function mcpPack(projectDir, args) {
  const srv = startServer(projectDir);
  srv.send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tests', version: '0' } },
  });
  srv.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'context_pocket_pack', arguments: args } });
  return srv.waitFor(2).then(() => {
    const res = srv.messages.find((m) => m.id === 2);
    srv.child.kill();
    if (!res) throw new Error('MCP 没有回包：context_pocket_pack');
    return res.result;
  });
}

function totalCost(capsule) {
  let bytes = 0;
  let tokens = 0;
  for (const block of ['hardConstraints', 'directEvidence', 'decisions', 'testsAndFiles', 'conflicts', 'gaps']) {
    for (const item of capsule[block]) {
      const cost = item.cost || { bytes: Buffer.byteLength(String(item.path || item.what || ''), 'utf8'), tokens: 0 };
      bytes += cost.bytes;
      tokens += cost.tokens;
    }
  }
  return { bytes, tokens };
}

test('capsule: a generated capsule passes its own validator and anchors every citable item', () => {
  const { pocketDir } = makeLinkedPocket('capsule-basic');
  addRedLines(pocketDir, [{ gist: '零依赖', body: '> 不得引入运行时依赖，只用 Node 内置模块' }]);

  const capsule = capsuleMod.buildCapsule(pocketDir, '倒排索引', {
    backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
  });

  assert.deepStrictEqual(capsuleMod.validateCapsule(capsule), [], '生成物必须零错误');
  assert.strictEqual(capsule.schema, 'context-capsule/v1');
  assert.strictEqual(capsule.budget.model, 'codepoint-v1', '成本模型必须写死 codepoint-v1');
  assert.deepStrictEqual(Object.keys(capsule).sort(), capsuleMod.CAPSULE_FIELDS.slice().sort(),
    '顶层只能有契约冻结的 13 个字段，多一个就是有人在把 Capsule 当通用容器');
  assert.ok(capsule.hardConstraints.length > 0);
  assert.ok(capsule.directEvidence.length > 0, '注入了 provider 就该有直接证据');
  assert.ok(capsule.testsAndFiles.length > 0, '决策节点连着的文件必须出现在 testsAndFiles');

  const snapshot = createSnapshot(pocketDir);
  const known = new Set(snapshot.sources.map((source) => source.path));
  for (const block of capsuleMod.ANCHORED_BLOCKS) {
    for (const item of capsule[block]) {
      const anchor = item.anchor;
      assert.ok(anchor, block + ' 的每一条都必须带 anchor');
      assert.strictEqual(anchor.pocket, path.basename(pocketDir));
      assert.ok(known.has(anchor.file), block + ': 锚点文件必须在快照里，不许编造');
      assert.ok(/^sha256:[0-9a-f]{64}$/.test(anchor.sourceHash));
      assert.deepStrictEqual(capsuleMod.validateAnchor(anchor), [], block + ': 锚点必须过 source-anchor/v1');
    }
  }
  for (const item of capsule.testsAndFiles) {
    assert.deepStrictEqual(Object.keys(item).sort(), ['basis', 'path'], 'testsAndFiles 用 {path, basis}，不加 anchor');
  }
  // 契约 §4：complete 只在没有遗漏且区块全覆盖时为 true；这里有一条显式未决项，所以是 false。
  assert.strictEqual(capsule.complete, false);
  assert.ok(capsule.gaps.length > 0, '夹具里的 Uncertain 必须成为 gap');
  assert.ok(capsule.planCounters.scanned > 0 && capsule.planCounters.materialized > 0);
});

test('capsule: a pocket with no red line is refused instead of returning an unconstrained capsule', () => {
  const { pocketDir } = makeLinkedPocket('capsule-bare');
  let error = null;
  try {
    capsuleMod.buildCapsule(pocketDir, '随便做点什么');
  } catch (e) {
    error = e;
  }
  assert.ok(error, '没有硬约束时必须抛错，而不是给一份没有约束的上下文');
  assert.strictEqual(error.code, 'MISSING_HARD_CONSTRAINT');
});

test('capsule: hard constraints are never trimmed, and every cut lands in omissions', () => {
  const { pocketDir } = makeLinkedPocket('capsule-budget');
  addRedLines(pocketDir, [
    { gist: '零依赖', body: LONG_RED_LINE },
    { gist: '不改契约', body: LONG_RED_LINE },
    { gist: '只读', body: LONG_RED_LINE },
  ]);

  const capsule = capsuleMod.buildCapsule(pocketDir, '倒排索引', {
    maxBytes: 256,
    backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
  });

  assert.deepStrictEqual(capsuleMod.validateCapsule(capsule), []);
  assert.strictEqual(capsule.hardConstraints.length, 3, '硬约束一条都不能少，哪怕它自己就超了预算');
  assert.ok(capsule.directEvidence.length === 0 && capsule.decisions.length === 0,
    '预算被硬约束吃满后，后面的区块必须被裁');
  const reasons = capsule.omissions.map((item) => item.reason);
  assert.ok(reasons.indexOf('hard-constraint-over-budget') !== -1, '超预算本身要如实记账');
  assert.ok(reasons.indexOf('budget') !== -1, '被裁的条目要逐条写进 omissions');
  assert.strictEqual(capsule.complete, false);
  for (const item of capsule.omissions) {
    if (item.reason !== 'budget') continue;
    assert.ok(item.anchor, '能定位的遗漏必须带 anchor，不许只说"省了 token"');
  }
  const spent = totalCost(capsule);
  assert.ok(spent.bytes > capsule.budget.bytes, '这个用例的前提就是硬约束自己超预算');
});

test('capsule: without a provider there is no pack evidence, and the omission says exactly why', () => {
  const { pocketDir } = makeLinkedPocket('capsule-noprovider');
  addRedLines(pocketDir, [{ gist: '零依赖', body: '> 不得引入运行时依赖' }]);

  const capsule = capsuleMod.buildCapsule(pocketDir, '倒排索引');
  assert.deepStrictEqual(capsule.directEvidence, []);
  assert.ok(capsule.omissions.some((item) => item.reason === 'no-background-provider'),
    'shared 层不反向依赖 lib，没注入 provider 就要说明证据为空的原因');

  const explicitNull = capsuleMod.buildCapsule(pocketDir, '倒排索引', { backgroundProvider: null });
  assert.deepStrictEqual(explicitNull.directEvidence, [], '显式 null 表示不要背景，不能被默认值覆盖');
});

test('capsule: expand adds sourced evidence under the same budget and refuses a stale capsule', () => {
  const { pocketDir } = makeLinkedPocket('capsule-expand');
  addRedLines(pocketDir, [
    { gist: '零依赖', body: '> 不得引入运行时依赖' },
    { gist: '只读', body: '> 不写派生缓存' },
  ]);

  // 先按默认预算展开：必须真的拿到东西。
  const roomy = capsuleMod.buildCapsule(pocketDir, '倒排索引', {
    backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
  });
  const roomyTarget = { kind: 'gap', index: 0 };
  const roomyExpanded = capsuleMod.expandCapsule(roomy, roomyTarget, { pocketDir });
  assert.ok(roomyExpanded.added.length > 0, '展开必须真的拿到东西');
  for (const item of roomyExpanded.added) {
    assert.ok(item.anchor, '展开出来的证据同样要带 anchor');
    assert.strictEqual(item.reason, 'adjacent-expansion');
  }
  assert.deepStrictEqual(capsuleMod.validateCapsule(roomyExpanded.capsule), []);

  // 再按紧预算展开：加不进去的必须进 omissions，且理由只能是 budget。
  const tight = capsuleMod.buildCapsule(pocketDir, '倒排索引', {
    maxBytes: 256,
    backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
  });
  const target = { kind: 'gap', index: 0 };
  const expanded = capsuleMod.expandCapsule(tight, target, { pocketDir });
  assert.ok(expanded.added.length + expanded.omitted.length > 0, '展开要么加进去，要么如实记账');
  for (const item of expanded.omitted) assert.strictEqual(item.reason, 'budget');
  assert.deepStrictEqual(capsuleMod.validateCapsule(expanded.capsule), []);
  const spent = totalCost(expanded.capsule);
  assert.ok(spent.bytes <= expanded.capsule.budget.bytes,
    '展开受总预算约束：加进去的条目不能把 capsule 撑破');
  assert.strictEqual(expanded.capsule.complete, false);

  // 源文件变了一个字节：身份不再成立，只能重建，不许把旧上下文拼进新答案。
  fs.appendFileSync(path.join(pocketDir, 'log.md'), '\n<!-- touched -->\n', 'utf8');
  assert.throws(() => capsuleMod.expandCapsule(roomy, roomyTarget, { pocketDir }),
    (error) => error.code === 'STALE_CAPSULE', '快照漂移后展开必须报 STALE_CAPSULE');
});

test('capsule: CLI --capsule emits one parseable JSON line, honours --out, and fails with a code', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('capsule-cli');
  addRedLines(pocketDir, [{ gist: '零依赖', body: '> 不得引入运行时依赖' }]);

  const ok = runCli(['pack', '倒排索引', '--capsule', '--json', '--dir', projectDir]);
  assert.strictEqual(ok.status, 0, ok.stdout);
  const lines = ok.stdout.trim().split('\n');
  assert.strictEqual(lines.length, 1, '--json 必须是一行，方便机器解析');
  const doc = JSON.parse(lines[0]);
  assert.strictEqual(doc.ok, true);
  assert.strictEqual(doc.action, 'capsule');
  assert.strictEqual(doc.schema, 'context-capsule/v1');
  assert.ok(doc.hardConstraints.length > 0);
  assert.strictEqual(doc.budget.model, 'codepoint-v1');

  const outPath = path.join(projectDir, 'capsule.json');
  const written = runCli(['pack', '倒排索引', '--capsule', '--json', '--out', outPath, '--dir', projectDir]);
  assert.strictEqual(written.status, 0, written.stdout);
  const writtenDoc = JSON.parse(written.stdout.trim());
  assert.strictEqual(writtenDoc.out, outPath);
  const onDisk = JSON.parse(fs.readFileSync(outPath, 'utf8'));
  const expected = Object.assign({}, writtenDoc);
  delete expected.ok;
  delete expected.action;
  delete expected.out;
  assert.deepStrictEqual(onDisk, expected, '--out 写出的必须是同一份 capsule（去掉 CLI 包装字段）');

  const bare = makeLinkedPocket('capsule-cli-bare');
  const failed = runCli(['pack', '倒排索引', '--capsule', '--json', '--dir', bare.projectDir]);
  assert.strictEqual(failed.status, 1);
  const failure = JSON.parse(failed.stdout.trim());
  assert.strictEqual(failure.ok, false);
  assert.strictEqual(failure.code, 'MISSING_HARD_CONSTRAINT');
  assert.strictEqual(failure.action, 'capsule');
});

test('capsule: default pack output is unchanged when --capsule is absent', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('capsule-default-pack');
  addRedLines(pocketDir, [{ gist: '零依赖', body: '> 不得引入运行时依赖' }]);

  const plain = runCli(['pack', '倒排索引', '--json', '--dir', projectDir]);
  assert.strictEqual(plain.status, 0, plain.stdout);
  const doc = JSON.parse(plain.stdout.trim());
  assert.strictEqual(doc.ok, true);
  assert.ok(Array.isArray(doc.items), '默认 pack 仍然返回 items');
  assert.strictEqual(doc.capsule, undefined, '默认 pack 不该多出 capsule 字段');
  assert.strictEqual(doc.schema, undefined, '默认 pack 不返回 capsule schema');
  assert.ok(doc.budget && typeof doc.budget.max === 'number', '默认 pack 的预算口径不变');
});

test('capsule: MCP capsule=true matches the CLI contract and reports codes on failure', () => {
  const { projectDir, pocketDir } = makeLinkedPocket('capsule-mcp');
  addRedLines(pocketDir, [{ gist: '零依赖', body: '> 不得引入运行时依赖' }]);

  const viaCli = JSON.parse(runCli(['pack', '倒排索引', '--capsule', '--json', '--dir', projectDir]).stdout.trim());

  return mcpPack(projectDir, { task: '倒排索引', capsule: true }).then((result) => {
    assert.ok(!result.isError, JSON.stringify(result).slice(0, 400));
    const payload = result.structuredContent;
    assert.strictEqual(payload.schema, 'context-capsule/v1');
    assert.strictEqual(payload.budget.model, 'codepoint-v1');
    assert.strictEqual(payload.hardConstraints.length, viaCli.hardConstraints.length,
      'MCP 与 CLI 必须同口径：同一任务、同一口袋，硬约束条数一致');
    assert.deepStrictEqual(payload.snapshot, viaCli.snapshot);
    const text = result.content.map((part) => part.text).join('\n');
    assert.strictEqual(JSON.parse(text).schema, 'context-capsule/v1', 'text 里也必须是同一份 capsule JSON');

    const bare = makeLinkedPocket('capsule-mcp-bare');
    return mcpPack(bare.projectDir, { task: '倒排索引', capsule: true });
  }).then((failed) => {
    assert.strictEqual(failed.isError, true);
    const text = failed.content.map((part) => part.text).join('\n');
    assert.ok(text.indexOf('MISSING_HARD_CONSTRAINT') !== -1, text);
  });
});
