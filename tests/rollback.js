'use strict';

/**
 * 3.9 回滚路径验证（PLAN-3.9 §12）
 *
 * §12 的六条回滚路径里，前面的套件已各自锁住五条：
 *   - Xi 快路径 `CP_LITE_FAST=0` 整体退回全量（lite/tests/fastlane.js）
 *   - Capsule 默认不加 `--capsule` 就不启用（tests/context-capsule.js）
 *   - `--no-index` 与索引结果一致（tests/context-contract.js / tests/context-pack 相关）
 *   - Relation Ledger 是派生投影，可删可重建（tests/workspace-relations.js）
 *   - 未批准的 Distill Candidate 不落盘（tests/distill-candidate.js）
 *
 * 这里补上缺的那一条 CLI 级验证：**删掉整个 `assets/graph/retrieval/`**。
 *   1. 删前查询走快档（exact-locator+filters），删后同一条查询回退全量真值路径
 *      （plan.fallback = true, fallbackReason = STALE_RETRIEVAL_INDEX），业务载荷逐字相同；
 *   2. 删 `retrieval/` 不影响 graph-store 自己的 verify（缓存是可选物，format 只认 store）；
 *   3. `graph rebuild` 后 retrieval 目录逐字节复原，查询重新走快档且载荷不变。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { assert, test, makeLinkedPocket, ROOT } = require('./harness');

const bridge = require(path.join(ROOT, 'lib', 'graph-store-bridge'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const PAYLOAD_FIELDS = ['nodes', 'edges', 'complete', 'truncated', 'reason', 'covered', 'omissions', 'path', 'pathEdges'];

function payloadOf(result) {
  const out = {};
  for (const field of PAYLOAD_FIELDS) {
    if (result[field] !== undefined) out[field] = result[field];
  }
  return out;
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

function readDirBytes(dir) {
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    out[name] = fs.readFileSync(path.join(dir, name));
  }
  return out;
}

test('rollback: deleting assets/graph/retrieval/ falls back to full scan with identical answers, rebuild restores it', () => {
  const { pocketDir } = makeLinkedPocket('rollback-retrieval');

  const rebuilt = runCli(['graph', 'rebuild', '--json'], pocketDir);
  assert.strictEqual(rebuilt.code, 0, 'graph rebuild must succeed: ' + rebuilt.stderr);
  const rDir = bridge.retrievalDir(pocketDir);
  assert.ok(fs.existsSync(rDir), 'graph rebuild must write assets/graph/retrieval/');
  const beforeBytes = readDirBytes(rDir);

  const before = jsonLine(runCli(['graph', 'active-at', '20000', '--json'], pocketDir));
  assert.strictEqual(before.ok, true);
  assert.strictEqual(before.plan.mode, 'exact-locator+filters', 'before rollback the query must use the fast retrieval');
  assert.strictEqual(before.plan.fallback, false);

  // —— 回滚：删掉整个 retrieval 目录 ——
  fs.rmSync(rDir, { recursive: true, force: true });
  assert.strictEqual(fs.existsSync(rDir), false);

  const after = jsonLine(runCli(['graph', 'active-at', '20000', '--json'], pocketDir));
  assert.strictEqual(after.ok, true, 'query must still work without the retrieval cache');
  assert.strictEqual(after.plan.mode, 'full-scan-reference', 'without retrieval/ the query must use the full-scan reference path');
  assert.strictEqual(after.plan.fallback, true, 'the fallback must be reported, not silent');
  assert.strictEqual(after.plan.fallbackReason, 'STALE_RETRIEVAL_INDEX');
  assert.strictEqual(after.stats.retrievalBytes, 0);
  assert.deepStrictEqual(payloadOf(after), payloadOf(before), 'the answer without the cache must be byte-for-byte the same');

  // 删缓存不影响 store 自身判定（format 只认 store）
  const verified = jsonLine(runCli(['graph', 'verify', '--json'], pocketDir));
  assert.strictEqual(verified.ok, true, 'deleting retrieval/ must not invalidate the graph store');
  assert.strictEqual(verified.status, 'fresh');

  // —— 重建：retrieval 逐字节复原，查询回到快档 ——
  const rebuiltAgain = runCli(['graph', 'rebuild', '--json'], pocketDir);
  assert.strictEqual(rebuiltAgain.code, 0, 'graph rebuild after rollback must succeed');
  const afterBytes = readDirBytes(rDir);
  assert.deepStrictEqual(Object.keys(afterBytes), Object.keys(beforeBytes));
  for (const name of Object.keys(beforeBytes)) {
    assert.ok(afterBytes[name].equals(beforeBytes[name]), name + ' must rebuild byte-identically after rollback');
  }

  const restored = jsonLine(runCli(['graph', 'active-at', '20000', '--json'], pocketDir));
  assert.strictEqual(restored.plan.mode, 'exact-locator+filters', 'after rebuild the query must use the fast path again');
  assert.strictEqual(restored.plan.fallback, false);
  assert.deepStrictEqual(payloadOf(restored), payloadOf(before), 'after rebuild the answer must stay identical');
});

test('rollback: graph queries keep working when retrieval/ is missing from a fresh checkout', () => {
  const { pocketDir } = makeLinkedPocket('rollback-nocache');
  // 还没跑过 graph rebuild：assets/graph 整个不存在，更没有 retrieval/
  assert.strictEqual(fs.existsSync(bridge.retrievalDir(pocketDir)), false);

  const result = jsonLine(runCli(['graph', 'active-at', '20000', '--json'], pocketDir));
  assert.strictEqual(result.ok, true, 'a fresh pocket without any cache must answer from the full-scan path');
  assert.strictEqual(result.plan.mode, 'full-scan-reference');
  assert.strictEqual(result.plan.fallback, false, 'no cache was ever expected here, so this is not a fallback');
  assert.strictEqual(result.plan.fallbackReason, null);
});