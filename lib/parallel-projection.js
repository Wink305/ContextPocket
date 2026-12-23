'use strict';

/**
 * parallel-projection：把 sources 按内容哈希分片并行派生，主线程确定性归并。
 *
 * 规范件：PLAN-4.0 §4.6。分片只是集合划分，归并只依赖排序后的集合：
 * k ∈ {1,2,4,8} 与串行路径产出的 nodes/edges/warnings/graphRoot 逐字节一致。
 * worker 报错/超时 → 主线程对该分片串行重跑同一派生函数，诊断单独记录，不进图字节。
 */

const os = require('os');
const crypto = require('crypto');
const path = require('path');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const GRAPH_PRIMITIVES = require('./graph-primitives');
const MERKLE = require('./merkle');
const { canonicalJson } = require('./provider-abi');

if (!isMainThread && workerData && workerData.cpShard === true) {
  Promise.resolve().then(() => {
    const mod = require(workerData.modulePath);
    const fn = mod[workerData.deriveExport || 'deriveShard'];
    return fn(workerData.payload);
  }).then(
    (result) => { parentPort.postMessage({ ok: true, result }); },
    (e) => { parentPort.postMessage({ ok: false, code: (e && e.code) || 'E_PROVIDER_CRASH', message: (e && e.message) || String(e) }); }
  );
}

const ALLOWED_JOBS = Object.freeze([1, 2, 4, 8]);

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function bucketOf(relPath, k) {
  return parseInt(sha256Hex(String(relPath)).slice(0, 8), 16) % k;
}

/** 触发阈值：文件数 > 200 或总字节 > 2MB 且 --jobs 未显式给 1；k ∈ {1,2,4,8} 且 ≤ cpus。 */
function planJobs(sources, jobs, cpus) {
  const cpuCount = Math.max(1, cpus || (os.cpus() && os.cpus().length) || 1);
  const cap = Math.min(8, cpuCount);
  const allowed = ALLOWED_JOBS.filter((n) => n <= cap);
  const keys = Object.keys(sources || {});
  let totalBytes = 0;
  for (const key of keys) {
    const s = sources[key] || {};
    totalBytes += typeof s.bytes === 'number' ? s.bytes : Buffer.byteLength(String(s.text || ''), 'utf8');
  }
  if (jobs === 1) return { k: 1, enabled: false, files: keys.length, totalBytes, reason: 'jobs=1' };
  if (jobs !== undefined && jobs !== null) {
    let chosen = 1;
    for (const n of allowed) if (n <= jobs) chosen = n;
    return { k: chosen, enabled: chosen > 1, files: keys.length, totalBytes, reason: chosen === 1 ? 'jobs-capped-to-1' : 'explicit-jobs' };
  }
  if (keys.length > 200 || totalBytes > 2 * 1024 * 1024) {
    const chosen = allowed[allowed.length - 1];
    return { k: chosen, enabled: chosen > 1, files: keys.length, totalBytes, reason: 'size-or-count-threshold' };
  }
  return { k: 1, enabled: false, files: keys.length, totalBytes, reason: 'below-parallel-threshold' };
}

function shardSources(sources, k) {
  const shards = [];
  for (let i = 0; i < k; i++) shards.push({});
  for (const key of Object.keys(sources || {}).sort()) {
    shards[bucketOf(key, k)][key] = sources[key];
  }
  return shards;
}

function runShardInWorker(modulePath, deriveExport, payload, timeoutMs, workerScriptPath) {
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let received = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(val);
    };
    let worker;
    try {
      worker = new Worker(workerScriptPath || __filename, {
        workerData: { cpShard: true, modulePath, deriveExport, payload },
      });
    } catch (e) {
      finish({ ok: false, code: 'E_PROVIDER_CRASH', message: e.message });
      return;
    }
    timer = setTimeout(() => {
      worker.terminate().catch(() => {});
      finish({ ok: false, code: 'E_PROVIDER_TIMEOUT', message: 'shard worker timed out' });
    }, timeoutMs);
    worker.on('message', (msg) => {
      received = true;
      worker.terminate().catch(() => {});
      finish(msg && msg.ok ? { ok: true, result: msg.result } : { ok: false, code: (msg && msg.code) || 'E_PROVIDER_CRASH', message: (msg && msg.message) || 'shard failed' });
    });
    worker.on('error', (err) => {
      worker.terminate().catch(() => {});
      finish({ ok: false, code: 'E_PROVIDER_CRASH', message: (err && err.message) || 'shard worker error' });
    });
    worker.on('exit', (code) => {
      if (!received) finish({ ok: false, code: 'E_PROVIDER_CRASH', message: 'shard worker exited ' + code });
    });
  });
}

function buildAdjacency(nodes, edges) {
  const out = Object.create(null);
  const inc = Object.create(null);
  for (const n of nodes) { out[n.id] = []; inc[n.id] = []; }
  for (const e of edges) {
    if (!out[e.from]) out[e.from] = [];
    if (!inc[e.to]) inc[e.to] = [];
    if (out[e.from].indexOf(e.to) === -1) out[e.from].push(e.to);
    if (inc[e.to].indexOf(e.from) === -1) inc[e.to].push(e.from);
  }
  const sortObjArrays = (obj) => {
    const sorted = {};
    for (const k of Object.keys(obj).sort()) sorted[k] = obj[k].slice().sort();
    return sorted;
  };
  return { out: sortObjArrays(out), in: sortObjArrays(inc) };
}

/**
 * 执行并行/串行投影。
 * options: { sources, provenance, k?, jobs?, cpus?, modulePath?, deriveExport?, mergeExport?,
 *            timeoutMs?, workerScriptPath?, fallbackHook? }
 */
async function projectParallel(options) {
  const opts = options || {};
  const sources = opts.sources || {};
  const provenance = opts.provenance || {};
  const modulePath = opts.modulePath || path.join(__dirname, 'symbol-extract.js');
  const deriveExport = opts.deriveExport || 'deriveShard';
  const mergeExport = opts.mergeExport || 'mergeShardOutputs';
  const timeoutMs = opts.timeoutMs || 10000;
  const plan = opts.k ? { k: opts.k, enabled: opts.k > 1 } : planJobs(sources, opts.jobs, opts.cpus);
  const k = plan.k;
  const partitions = shardSources(sources, k);
  const mod = require(modulePath);
  const deriveFn = mod[deriveExport];
  const mergeFn = mod[mergeExport];

  const shardOutputs = [];
  const diagnostics = [];
  for (let i = 0; i < partitions.length; i++) {
    const payload = { sources: partitions[i], provenance, shardIndex: i, k };
    if (opts.fallbackHook && typeof opts.fallbackHook === 'function') {
      // 测试注入：返回非 null 则模拟 worker 故障码并触发主线程串行重跑
      const injected = await opts.fallbackHook(i, payload);
      if (injected) {
        diagnostics.push({ shard: i, code: injected, fallback: true });
        shardOutputs.push(deriveFn(payload));
        continue;
      }
    }
    if (k === 1) {
      shardOutputs.push(deriveFn(payload));
      continue;
    }
    const res = await runShardInWorker(modulePath, deriveExport, payload, timeoutMs, opts.workerScriptPath);
    if (res.ok) shardOutputs.push(res.result);
    else {
      diagnostics.push({ shard: i, code: res.code, fallback: true });
      try {
        shardOutputs.push(deriveFn(payload));
      } catch (e) {
        return { ok: false, code: e.code || 'E_PROVIDER_CRASH', message: e.message, k, diagnostics };
      }
    }
  }

  let merged;
  try {
    if (typeof mergeFn === 'function') merged = mergeFn(shardOutputs, sources, provenance);
    else {
      const nodeMap = new Map();
      const edgeMap = new Map();
      const warnSet = new Set();
      for (const s of shardOutputs) {
        for (const n of s.nodes) if (!nodeMap.has(n.id)) nodeMap.set(n.id, n);
        for (const e of s.edges) edgeMap.set(e.from + '|' + e.to + '|' + e.type, e);
        for (const w of s.warnings || []) warnSet.add(w);
      }
      merged = {
        nodes: Array.from(nodeMap.values()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        edges: Array.from(edgeMap.values()).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0) || (a.to < b.to ? -1 : a.to > b.to ? 1 : 0)),
        warnings: Array.from(warnSet).sort(),
      };
    }
  } catch (e) {
    return { ok: false, code: e.code || 'E_PROVIDER_CRASH', message: e.message, k, diagnostics };
  }

  const graph = { nodes: merged.nodes, edges: merged.edges };
  const canonical = canonicalJson(graph);
  const graphRoot = 'sha256:' + sha256Hex(canonical);
  let merkleRoot = null;
  try { merkleRoot = MERKLE.graphRootOf(graph, GRAPH_PRIMITIVES.V5_PROFILE).root; } catch (e) { merkleRoot = null; }
  return {
    ok: true,
    k,
    graph,
    graphRoot,
    merkleRoot,
    adjacency: buildAdjacency(merged.nodes, merged.edges),
    warnings: merged.warnings || [],
    shapeDigest: merged.shapeDigest || null,
    bytes: Buffer.byteLength(canonical, 'utf8'),
    diagnostics,
  };
}

module.exports = {
  ALLOWED_JOBS,
  bucketOf,
  planJobs,
  shardSources,
  projectParallel,
};
