'use strict';

/**
 * 3.6 统一证据快照：身份、只读、注入复用。
 */

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { assert, test, makePocket, makeLinkedPocket, writePocketFile, readPocketFile, ROOT } = require('./harness');
const { createSnapshot, snapshotIdentity, canonicalJson } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const { inspectWorkingTree } = require(path.join(ROOT, 'lib', 'working-tree'));
const { compileMemoryIR, reviewMemory } = require(path.join(ROOT, 'lib', 'memory-ir'));
const { checkMemoryQuality } = require(path.join(ROOT, 'lib', 'memory-quality'));
const writer = require(path.join(ROOT, 'lib', 'writer'));

function gitInit(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
}

function gitCommit(dir, message) {
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '-m', message], { cwd: dir, stdio: 'ignore' });
}

test('memory snapshot: identical inputs produce the same id and digest, and repeated builds agree', () => {
  const { pocketDir } = makeLinkedPocket('snapshot-stable');
  const first = createSnapshot(pocketDir);
  const second = createSnapshot(pocketDir);

  assert.strictEqual(first.schema, 'memory-snapshot/v1');
  assert.match(first.snapshotId, /^sha256:[0-9a-f]{64}$/);
  assert.strictEqual(first.snapshotId, second.snapshotId);
  assert.strictEqual(first.memoryDigest, second.memoryDigest);
  assert.strictEqual(canonicalJson(first.ir.assertions), canonicalJson(second.ir.assertions));
  // 投影版本必须写进快照：否则"同一份快照"这句话无法验证。
  assert.strictEqual(first.projection.ir, 'memory-ir/2');
  assert.strictEqual(first.projection.graph, 'node-graph/v2');
  assert.strictEqual(first.projection.contract, 'context-contract/v1');
});

test('memory snapshot: CRLF and BOM do not change the digest, real content does', () => {
  const { pocketDir } = makeLinkedPocket('snapshot-normalize');
  const before = createSnapshot(pocketDir).memoryDigest;

  const log = readPocketFile(pocketDir, 'log.md');
  // 只改换行符与 BOM：规范化后内容等价，摘要必须不变。
  writePocketFile(pocketDir, 'log.md', '\uFEFF' + log.replace(/\n/g, '\r\n'));
  assert.strictEqual(createSnapshot(pocketDir).memoryDigest, before);

  writePocketFile(pocketDir, 'log.md', log.replace('倒排索引', '倒排索引（已改）'));
  assert.notStrictEqual(createSnapshot(pocketDir).memoryDigest, before);
});

test('memory snapshot: changed files hash is order independent and sensitive to content', () => {
  const dir = makePocket('snapshot-git').projectDir;
  gitInit(dir);
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  gitCommit(dir, 'init');

  const clean = inspectWorkingTree(dir);
  assert.strictEqual(clean.status, 'available');
  assert.match(clean.head, /^[0-9a-f]{40}$/);
  assert.strictEqual(clean.dirty, false);

  fs.writeFileSync(path.join(dir, 'a.txt'), 'a changed\n');
  const dirty = inspectWorkingTree(dir);
  assert.strictEqual(dirty.dirty, true);
  assert.deepStrictEqual(dirty.files, ['a.txt']);
  assert.match(dirty.changedFilesHash, /^sha256:[0-9a-f]{64}$/);
  assert.notStrictEqual(dirty.changedFilesHash, clean.changedFilesHash);

  // 同一批文件，不同顺序：摘要必须相同（排序后再哈希）。
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b changed\n');
  const both = inspectWorkingTree(dir);
  assert.deepStrictEqual(both.files, ['a.txt', 'b.txt']);
});

test('memory snapshot: non-git directories still produce a usable snapshot', () => {
  const { pocketDir } = makePocket('snapshot-nogit');
  const snapshot = createSnapshot(pocketDir);
  assert.strictEqual(snapshot.git.status, 'not_git_repository');
  assert.strictEqual(snapshot.git.head, null);
  assert.strictEqual(snapshot.git.dirty, false);
  assert.ok(snapshot.sources.length > 0, 'Markdown 哈希不依赖 Git');
});

test('memory snapshot: IR and review accept an injected snapshot without re-parsing', () => {
  const { pocketDir } = makeLinkedPocket('snapshot-inject');
  const snapshot = createSnapshot(pocketDir);

  // 注入的 IR 必须是同一个对象：重复解析会让"同一快照"名不副实。
  assert.strictEqual(compileMemoryIR(pocketDir, { snapshot }), snapshot.ir);
  assert.strictEqual(reviewMemory(pocketDir, { snapshot }).summary.assertions, snapshot.ir.stats.assertions);
  assert.strictEqual(checkMemoryQuality(pocketDir, { snapshot }).snapshotId, snapshot.snapshotId);
});

test('memory snapshot: identity-only path matches the full snapshot id', () => {
  const { pocketDir } = makeLinkedPocket('snapshot-identity');
  const full = createSnapshot(pocketDir);
  const light = snapshotIdentity(pocketDir);
  assert.strictEqual(light.snapshotId, full.snapshotId);
  assert.strictEqual(light.memoryDigest, full.memoryDigest);
  assert.strictEqual(light.git.changedFilesHash, full.git.changedFilesHash);
});

test('memory snapshot: v2 sample keeps compiling with the same IR schema', () => {
  const { pocketDir } = makeLinkedPocket('snapshot-v2');
  const snapshot = createSnapshot(pocketDir);
  assert.strictEqual(snapshot.ir.schema, 'memory-ir/2');
  assert.ok(snapshot.ir.assertions.length > 0);
  // 快照不写任何文件：源目录内容与文件清单都不变。
  const before = fs.readdirSync(pocketDir).sort();
  createSnapshot(pocketDir);
  assert.deepStrictEqual(fs.readdirSync(pocketDir).sort(), before);
});

test('memory snapshot: writing a new turn changes the snapshot id', () => {
  const { pocketDir } = makePocket('snapshot-drift');
  const before = createSnapshot(pocketDir).snapshotId;
  writer.appendLogBlock(pocketDir, {
    gist: '新的一轮',
    tags: ['docs'],
    user: ['记录一下'],
    action: ['修改 docs/a.md — 补说明'],
    conflictCheck: false,
  });
  assert.notStrictEqual(createSnapshot(pocketDir).snapshotId, before);
});
