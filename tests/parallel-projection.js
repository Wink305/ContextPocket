'use strict';

/**
 * M4 parallel-projection 测试（PLAN 4.6 / 4.10）：
 *   - 1k 与 10k 节点规模 × k=1,2,4,8：graphRoot / merkleRoot / adjacency / canonical graph 字节一致（真实 worker_threads）
 *   - 真实 symbol-extract 源文件在 k=1,2,4,8 下结果字节一致
 *   - 注入 worker 故障（fallbackHook 与自定义崩溃/超时 worker 脚本）回退主线程串行后字节一致，且诊断不进入图字节
 *   - 同 provider 同 id 异 hash 报 E_PROVIDER_NONDETERMINISTIC；不同 provider 冲突确定性择一并告警
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assert, test, tmpProject } = require('./harness');
const { ALLOWED_JOBS, planJobs, shardSources, projectParallel } = require('../lib/parallel-projection');
const { mergeShardOutputs, deriveShard } = require('../lib/symbol-extract');
const { canonicalJson } = require('../lib/provider-abi');

const SYNTH_MODULE = path.join(__dirname, 'fixtures', 'parallel-synth-derive.js');
const PROV = { providerId: 'synth.test', version: '1.0.0', digest: 'sha256:' + 'd'.repeat(64) };

function sha(t) {
  return 'sha256:' + crypto.createHash('sha256').update(t, 'utf8').digest('hex');
}

function makeSyntheticSources(n) {
  const out = {};
  for (let i = 0; i < n; i++) {
    const key = 'pkg' + (i % 50) + '/mod' + i;
    out[key] = { text: 'export const x' + i + ' = ' + i + ';\n', parent: i > 0 ? 'pkg' + (i % 50) + '/mod' + (i - 1) : undefined };
  }
  return out;
}

function stripRuntimeFields(res) {
  return canonicalJson({
    graphRoot: res.graphRoot,
    merkleRoot: res.merkleRoot,
    adjacency: res.adjacency,
    shapeDigest: res.shapeDigest,
    warnings: res.warnings,
    bytes: res.bytes,
    graph: res.graph,
  });
}

test('parallel-projection: planJobs caps k to {1,2,4,8} and respects cpus and size thresholds', () => {
  assert.deepStrictEqual(ALLOWED_JOBS, [1, 2, 4, 8]);
  const small = { 'a.js': { text: 'x' } };
  assert.strictEqual(planJobs(small, undefined, 16).k, 1, '小输入默认不启用并行');
  const big = {};
  for (let i = 0; i < 260; i++) big['src/f' + i + '.js'] = { text: 'const v' + i + ' = 1;\n' };
  const p16 = planJobs(big, undefined, 16);
  assert.ok(ALLOWED_JOBS.includes(p16.k) && p16.k > 1);
  assert.strictEqual(planJobs(big, 8, 2).k, 2, '并行度不超过可用 cpu 上限');
  assert.strictEqual(planJobs(big, 3, 16).k, 2, 'jobs=3 归并到不超过 3 的最大允许并行度 2');
  const parts = shardSources(big, 4);
  assert.strictEqual(parts.length, 4);
  assert.strictEqual(parts.reduce((acc, s) => acc + Object.keys(s).length, 0), 260, '分片是输入键的不重不漏划分');
});

test('parallel-projection: 1k and 10k node scale byte-identical across k=1,2,4,8 in real workers', async () => {
  for (const n of [1000, 10000]) {
    const sources = makeSyntheticSources(n);
    const baseline = await projectParallel({ sources, provenance: PROV, modulePath: SYNTH_MODULE, k: 1 });
    assert.strictEqual(baseline.ok, true, 'k=1 baseline failed: ' + JSON.stringify(baseline));
    assert.strictEqual(baseline.graph.nodes.length, n, '合成 Symbol 节点数应为 ' + n);
    for (const k of [2, 4, 8]) {
      const res = await projectParallel({ sources, provenance: PROV, modulePath: SYNTH_MODULE, k });
      assert.strictEqual(res.ok, true, 'n=' + n + ' k=' + k + ' failed: ' + JSON.stringify(res));
      assert.strictEqual(stripRuntimeFields(res), stripRuntimeFields(baseline),
        'n=' + n + ' k=' + k + ' 的 graphRoot/merkleRoot/adjacency/shapeDigest 必须与 k=1 字节一致');
    }
  }
});

test('parallel-projection: real symbol-extract on >200 source files is identical for k=1,2,4,8', async () => {
  const sources = {};
  for (let i = 0; i < 220; i++) {
    const dir = i % 2 === 0 ? 'src' : 'lib';
    sources[dir + '/file' + i + '.js'] = {
      text: 'export function fn' + i + '(x) { return x + ' + i + '; }\nexport class C' + i + ' {}\n',
    };
  }
  const baseline = await projectParallel({ sources, provenance: PROV, k: 1 });
  assert.strictEqual(baseline.ok, true);
  for (const k of [2, 4, 8]) {
    const res = await projectParallel({ sources, provenance: PROV, k });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(stripRuntimeFields(res), stripRuntimeFields(baseline), 'symbol-extract k=' + k + ' 必须与串行字节一致');
    assert.strictEqual(res.shapeDigest, baseline.shapeDigest);
  }
});

test('parallel-projection: injected faultHook and real crashing/hanging worker scripts fall back byte-identically without polluting graph bytes', async () => {
  const sources = makeSyntheticSources(600);
  const clean = await projectParallel({ sources, provenance: PROV, modulePath: SYNTH_MODULE, k: 4 });

  const hookRes = await projectParallel({
    sources, provenance: PROV, modulePath: SYNTH_MODULE, k: 4,
    fallbackHook: async (i) => (i === 1 || i === 3 ? 'E_PROVIDER_CRASH' : null),
  });
  assert.strictEqual(hookRes.ok, true);
  assert.strictEqual(stripRuntimeFields(hookRes), stripRuntimeFields(clean), '故障回退后图结果必须与无故障字节一致');
  assert.strictEqual(hookRes.diagnostics.length, 2);
  assert.strictEqual(hookRes.diagnostics[0].fallback, true);
  assert.ok(canonicalJson(hookRes.graph).indexOf('E_PROVIDER_') === -1, '图字节中不得混入诊断故障码');
  assert.ok(!hookRes.warnings.some((w) => /fallback|E_PROVIDER_/.test(w)), 'warnings 中也不得混入分片回退诊断');

  // 真实 worker 崩溃脚本（worker_threads 直接抛错退出）
  const crashScript = path.join(tmpProject('pp-crash-worker'), 'crash-worker.js');
  fs.writeFileSync(crashScript, "const { workerData } = require('worker_threads');\nthrow new Error('synthetic worker crash ' + workerData.payload.shardIndex);\n");
  const crashRes = await projectParallel({ sources, provenance: PROV, modulePath: SYNTH_MODULE, k: 2, workerScriptPath: crashScript });
  assert.strictEqual(crashRes.ok, true, 'worker 崩溃应回退主线程而非整体失败');
  assert.strictEqual(stripRuntimeFields(crashRes), stripRuntimeFields(clean));
  assert.ok(crashRes.diagnostics.length >= 1 && crashRes.diagnostics.every((d) => d.code === 'E_PROVIDER_CRASH' && d.fallback));

  // 真实 worker 挂起超时脚本 → E_PROVIDER_TIMEOUT 回退
  const hangScript = path.join(tmpProject('pp-hang-worker'), 'hang-worker.js');
  fs.writeFileSync(hangScript, 'setInterval(function() {}, 1000);\n');
  const hangRes = await projectParallel({ sources, provenance: PROV, modulePath: SYNTH_MODULE, k: 1, timeoutMs: 500, workerScriptPath: hangScript });
  // k=1 在主线程直接跑 deriveFn，绕过 workerScriptPath；用 k=2 测真实超时回退
  const hangRes2 = await projectParallel({ sources, provenance: PROV, modulePath: SYNTH_MODULE, k: 2, timeoutMs: 500, workerScriptPath: hangScript });
  assert.strictEqual(hangRes2.ok, true);
  assert.strictEqual(stripRuntimeFields(hangRes2), stripRuntimeFields(clean));
  assert.ok(hangRes2.diagnostics.some((d) => d.code === 'E_PROVIDER_TIMEOUT'), '挂起 worker 应记录 E_PROVIDER_TIMEOUT 诊断: ' + JSON.stringify(hangRes2.diagnostics));
  assert.strictEqual(hangRes.k, 1);
});

test('parallel-projection: conflicting nodes from same providerId with different contentHash throw E_PROVIDER_NONDETERMINISTIC', async () => {
  const baseNode = (contentHash, providerId) => ({
    id: 'symbol:src/a.js#function:f',
    type: 'Symbol',
    label: 'f',
    contentHash,
    evidenceStrength: 'weak',
    provenance: { providerId: providerId || 'cp.symbols', version: '1.0.0', digest: sha(contentHash) },
  });
  const sources = { 'src/a.js': { text: 'export function f() {}\n' } };
  const shardWrap = (nodes) => ({ nodes, edges: [], warnings: [], pendingImports: [], exportsByFile: {}, symbolsByFile: {} });
  const outA = shardWrap([baseNode('sha256:' + '1'.repeat(64))]);
  const outB = shardWrap([baseNode('sha256:' + '2'.repeat(64))]);
  assert.throws(() => mergeShardOutputs([outA, outB], sources, { providerId: 'cp.symbols' }), (err) => err.code === 'E_PROVIDER_NONDETERMINISTIC');

  // 不同 providerId 同 id 冲突：确定性择一并记 provider-node-collision 警告，不抛错
  const pA = Object.assign({}, outA.nodes[0], { provenance: { providerId: 'prov.a', digest: sha('a') } });
  const pB = Object.assign({}, outB.nodes[0], { provenance: { providerId: 'prov.b', digest: sha('b') } });
  const mergedOther = mergeShardOutputs(
    [shardWrap([pA]), shardWrap([pB])],
    sources,
    { providerId: 'host' },
  );
  assert.strictEqual(mergedOther.nodes.length, 1);
  assert.ok(mergedOther.warnings.some((w) => w.indexOf('provider-node-collision:') === 0), '跨 provider 冲突应产生告警');

  // projectParallel 归并阶段捕获冲突并以 ok:false + 稳定 code 返回（不退出宿主）
  const conflictModule = path.join(tmpProject('pp-conflict-mod'), 'conflict-derive.js');
  fs.writeFileSync(conflictModule, [
    'exports.mergeShardOutputs = require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'symbol-extract.js')) + ').mergeShardOutputs;',
    'function make(idHash) { return { id: "same-id", type: "Symbol", label: "same", contentHash: idHash, evidenceStrength: "weak", provenance: { providerId: "same.prov" } }; }',
    'exports.deriveShard = function(payload) {',
    '  const i = payload.shardIndex || 0;',
    '  return { nodes: [make(i % 2 === 0 ? "sha256:' + '1'.repeat(64) + '" : "sha256:' + '2'.repeat(64) + '")], edges: [], warnings: [], pendingImports: [], exportsByFile: {}, symbolsByFile: {} };',
    '};',
  ].join('\n'));
  const parallelConflict = await projectParallel({ sources: { 'a.js': { text: 'x' } }, k: 2, modulePath: conflictModule });
  assert.strictEqual(parallelConflict.ok, false, '同 provider 异 hash 在并行归并中必须失败返回');
  assert.strictEqual(parallelConflict.code, 'E_PROVIDER_NONDETERMINISTIC');
});

test('parallel-projection: single-shard deriveShard fallback via projectParallel matches extractSymbolGraph merge invariants', async () => {
  const sources = { 'src/x.py': { text: 'def alpha(x):\n    return x\n\ndef beta():\n    return alpha(1)\n' } };
  const directShard = deriveShard({ sources, provenance: PROV });
  const merged = mergeShardOutputs([directShard], sources, PROV);
  const p = await projectParallel({ sources, provenance: PROV, k: 1 });
  assert.strictEqual(p.ok, true);
  assert.strictEqual(p.graph.nodes.length, merged.nodes.length);
  assert.strictEqual(p.graphRoot, sha(canonicalJson(p.graph)));
});
