'use strict';

/**
 * 3.8 图存储接主线：真实口袋 → bridge → CLI。
 *
 * 锁的是四件事：
 *   1. stats / merkle / verify --deep 都能从当前 Markdown 现场派生，且 root 一致；
 *   2. 三个命令只读，不创建也不刷新旧的 assets/graph.jsonl；
 *   3. merkle 的包含 / 不存在证明能被 verifyProofArtifact 校验；
 *   4. CLI 的 --json 仍是一行，失败路径退出 1。
 */

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { assert, test, makePocket, ROOT } = require('./harness');

const bridge = require(path.join(ROOT, 'shared', 'graph-store-bridge'));
const merkle = require(path.join(ROOT, 'shared', 'merkle'));
const writer = require(path.join(ROOT, 'lib', 'writer'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const ROOT_RE = /^sha256:[0-9a-f]{64}$/;

function seededPocket(tag) {
  const made = makePocket(tag);
  writer.appendLogBlock(made.pocketDir, {
    user: '第一次',
    action: 'created test/a.js — 初始',
    gist: '第一次',
    when: '2026-12-05',
    tags: ['test'],
  });
  writer.appendLogBlock(made.pocketDir, {
    user: '第二次',
    action: 'modified test/a.js — 修正',
    gist: '第二次',
    when: '2026-12-06',
    tags: ['test'],
  });
  return made;
}

function runCli(args, dir) {
  const argv = [...args, '--dir', dir];
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...argv], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stdout };
  } catch (e) {
    return {
      code: typeof e.status === 'number' ? e.status : 1,
      stdout: e.stdout || '',
      stderr: e.stderr || '',
    };
  }
}

function jsonLine(result) {
  const lines = result.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  assert.strictEqual(lines.length, 1, '--json 只应输出一行，实际：\n' + result.stdout);
  return JSON.parse(lines[0]);
}

test('graph store: stats derives from markdown without writing the JSONL cache', () => {
  const made = seededPocket('store-stats-');
  const stats = bridge.statsOf(made.pocketDir);
  assert.strictEqual(stats.ok, true);
  assert.ok(stats.nodes >= 2, '至少应有两个事件节点，实际 ' + stats.nodes);
  assert.ok(stats.edges >= 1, '至少应有一条边，实际 ' + stats.edges);
  assert.match(stats.graphRoot, ROOT_RE);
  assert.strictEqual(stats.leafCount, stats.nodes, '当前每个节点一片叶子');
  assert.ok(stats.units >= stats.sources, '每个源至少一个单元');
  assert.ok(stats.serializedBytes > 0);
  assert.strictEqual(stats.danglingEdges, 0);
  assert.ok(!fs.existsSync(path.join(made.pocketDir, 'assets', 'graph.jsonl')),
    'stats 不能顺手写旧缓存');

  const again = bridge.statsOf(made.pocketDir);
  assert.strictEqual(again.graphRoot, stats.graphRoot, '同一份源必须得到同一个根');
});

test('graph store: merkle proofs verify against the reported root', () => {
  const made = seededPocket('store-merkle-');
  const built = bridge.buildStore(made.pocketDir);
  const ids = [...built.state.nodes.keys()];
  assert.ok(ids.length > 0);

  const inclusion = bridge.merkleOf(made.pocketDir, { proof: ids[0] });
  assert.match(inclusion.graphRoot, ROOT_RE);
  assert.strictEqual(inclusion.proof.kind, 'inclusion');
  const verified = merkle.verifyProofArtifact(inclusion.proof, inclusion.graphRoot, ids[0]);
  assert.strictEqual(verified.ok, true, JSON.stringify(verified));

  const missing = 'no:such:node';
  const exclusion = bridge.merkleOf(made.pocketDir, { absent: missing });
  assert.strictEqual(exclusion.absent.kind, 'exclusion');
  assert.strictEqual(exclusion.absent.nodeId, missing);
  const verifiedAbsent = merkle.verifyProofArtifact(exclusion.absent, exclusion.graphRoot, missing);
  assert.strictEqual(verifiedAbsent.ok, true, JSON.stringify(verifiedAbsent));
});

test('graph store: CLI stats / merkle / verify --deep agree on one root', () => {
  const made = seededPocket('store-cli-');
  const stats = jsonLine(runCli(['graph', 'stats', '--json'], made.projectDir));
  assert.strictEqual(stats.ok, true);
  assert.match(stats.graphRoot, ROOT_RE);

  const merkleOut = jsonLine(runCli(['graph', 'merkle', '--json'], made.projectDir));
  assert.strictEqual(merkleOut.ok, true);
  assert.strictEqual(merkleOut.graphRoot, stats.graphRoot);

  const verify = jsonLine(runCli(['graph', 'verify', '--deep', '--json'], made.projectDir));
  assert.strictEqual(verify.ok, true);
  assert.strictEqual(verify.deep, true);
  assert.strictEqual(verify.graphRoot, stats.graphRoot);
  assert.deepStrictEqual(verify.issues, []);

  const built = bridge.buildStore(made.pocketDir);
  const id = [...built.state.nodes.keys()][0];
  const proof = jsonLine(runCli(['graph', 'merkle', '--proof', id, '--json'], made.projectDir));
  assert.strictEqual(proof.ok, true);
  assert.strictEqual(proof.proof.kind, 'inclusion');

  const absent = jsonLine(runCli(['graph', 'merkle', '--absent', 'no:such:node', '--json'], made.projectDir));
  assert.strictEqual(absent.absent.kind, 'exclusion');

  assert.ok(!fs.existsSync(path.join(made.pocketDir, 'assets', 'graph.jsonl')),
    '三个只读命令不能写旧缓存');
});

test('graph store: --proof without an id fails with exit 1 and one JSON line', () => {
  const made = seededPocket('store-bad-');
  const result = runCli(['graph', 'merkle', '--proof', '--json'], made.projectDir);
  assert.strictEqual(result.code, 1);
  const payload = jsonLine(result);
  assert.strictEqual(payload.ok, false);
  assert.match(payload.error, /need a node id/);
});

test('graph store: rebuild writes assets/graph byte-identically and verify catches a flipped segment', () => {
  const made = seededPocket('store-cache-');
  const dir = path.join(made.pocketDir, 'assets', 'graph');

  const rebuilt = jsonLine(runCli(['graph', 'rebuild', '--json'], made.projectDir));
  assert.strictEqual(rebuilt.ok, true);
  assert.strictEqual(rebuilt.store.path, dir);
  assert.ok(fs.existsSync(path.join(dir, 'manifest.json')), 'rebuild 要写 manifest');
  const files = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  assert.deepStrictEqual(files, ['adjacency.bin', 'deps.json', 'edges.bin', 'leaves.bin', 'manifest.json', 'nodes.bin', 'strings.bin']);
  // 3.9 起 rebuild 同时写 graph-retrieval/v1 快档：它是 assets/graph 下的子目录，
  // 不是 store 的段 —— 段仍然是上面那七个文件，一个不多一个不少。
  assert.ok(fs.existsSync(path.join(dir, 'retrieval', 'manifest.json')),
    'rebuild 要同步建快档 manifest（删掉它可以回退真值路径，但不该默认缺失）');
  assert.ok(fs.existsSync(path.join(made.pocketDir, 'assets', 'graph.jsonl')), '旧 JSONL 审计视图仍然双写');

  const first = {};
  for (const name of files) first[name] = fs.readFileSync(path.join(dir, name));
  fs.rmSync(dir, { recursive: true, force: true });
  runCli(['graph', 'rebuild', '--json'], made.projectDir);
  for (const name of files) {
    assert.ok(fs.readFileSync(path.join(dir, name)).equals(first[name]), `${name} 删掉重建必须逐字节一致`);
  }

  const nodesPath = path.join(dir, 'nodes.bin');
  const bytes = fs.readFileSync(nodesPath);
  bytes[0] = bytes[0] ^ 0xff;
  fs.writeFileSync(nodesPath, bytes);

  const tampered = runCli(['graph', 'verify', '--json'], made.projectDir);
  assert.strictEqual(tampered.code, 1);
  const payload = jsonLine(tampered);
  assert.strictEqual(payload.ok, false);
  assert.strictEqual(payload.store.status, 'corrupt');
  assert.match(payload.store.issues[0].problem, /crc32/);

  const deep = runCli(['graph', 'verify', '--deep', '--json'], made.projectDir);
  assert.strictEqual(deep.code, 1);
  assert.strictEqual(jsonLine(deep).ok, false);

  assert.strictEqual(runCli(['graph', 'rebuild', '--json'], made.projectDir).code, 0);
  assert.strictEqual(jsonLine(runCli(['graph', 'verify', '--json'], made.projectDir)).ok, true);
});

test('graph store: show uses the store, heals a stale one, and does not create a missing cache', () => {
  const made = seededPocket('store-show-');
  runCli(['graph', 'rebuild', '--json'], made.projectDir);
  const manifestPath = path.join(made.pocketDir, 'assets', 'graph', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const before = manifest.graphRoot;

  // 缓存图必须和 createSnapshot().nodeGraph 是同一张：缺 Evidence 就会在这里露馅。
  const snapshotGraph = require(path.join(ROOT, 'shared', 'memory-snapshot'))
    .createSnapshot(made.pocketDir).nodeGraph;
  assert.strictEqual(manifest.nodeCount, snapshotGraph.nodes.length);
  const built = bridge.buildStore(made.pocketDir);
  assert.strictEqual(built.root.root, merkle.graphRootOf(snapshotGraph).root,
    'store 根必须等于同一快照图的 merkle 根');
  const stats = jsonLine(runCli(['graph', 'stats', '--json'], made.projectDir));
  assert.strictEqual(stats.nodes, snapshotGraph.nodes.length);
  assert.ok(stats.nodes > 0);

  // 旧 JSONL 删掉也不影响 show：它只吃 store。
  fs.rmSync(path.join(made.pocketDir, 'assets', 'graph.jsonl'), { force: true });
  const shown = jsonLine(runCli(['graph', 'show', 'event:T1', '--json'], made.projectDir));
  assert.strictEqual(shown.ok, true);
  assert.strictEqual(shown.node.id, 'event:T1');

  // 源变了：下一次查询应自愈（stale → 重建），根随之变化。
  writer.appendLogBlock(made.pocketDir, {
    user: '第三次',
    action: 'created test/b.js — 新增',
    gist: '第三次',
    when: '2026-12-06',
    tags: ['test'],
  });
  const after = jsonLine(runCli(['graph', 'show', 'event:T1', '--json'], made.projectDir));
  assert.strictEqual(after.ok, true);
  const healed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).graphRoot;
  assert.notStrictEqual(healed, before, 'stale 缓存必须被重写');
  assert.strictEqual(jsonLine(runCli(['graph', 'verify', '--json'], made.projectDir)).ok, true);

  // missing：现场派生，不偷偷建缓存（要不要建由 rebuild 显式决定）。
  fs.rmSync(path.join(made.pocketDir, 'assets', 'graph'), { recursive: true, force: true });
  const derived = jsonLine(runCli(['graph', 'show', 'event:T1', '--json'], made.projectDir));
  assert.strictEqual(derived.ok, true);
  assert.ok(!fs.existsSync(path.join(made.pocketDir, 'assets', 'graph', 'manifest.json')),
    '缺失时读路径不能静默写盘');
});

test('graph store: a dirty Git working tree invalidates the cache', () => {
  const made = seededPocket('store-git-');
  const git = (args) => execFileSync('git', args, { cwd: made.projectDir, stdio: 'ignore' });
  git(['init', '-q']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'ContextPocket Test']);
  git(['add', '.gitignore', 'app.js']);
  git(['commit', '-qm', 'init']);

  const manifestPath = path.join(made.pocketDir, 'assets', 'graph', 'manifest.json');
  runCli(['graph', 'rebuild', '--json'], made.projectDir);
  const before = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  // 只改非口袋源文件：Markdown 全没动，但 evidence:git 的身份变了。
  fs.appendFileSync(path.join(made.projectDir, 'app.js'), '\n// dirty\n', 'utf8');
  assert.strictEqual(jsonLine(runCli(['graph', 'show', 'event:T1', '--json'], made.projectDir)).ok, true);

  const after = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.notStrictEqual(after.git.changedFilesHash, before.git.changedFilesHash,
    'Git 脏工作树必须让缓存失效');
  assert.notStrictEqual(after.graphRoot, before.graphRoot, 'evidence:git 变了，根也要变');
});
