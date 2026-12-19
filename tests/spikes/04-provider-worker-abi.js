'use strict';

/**
 * M0 spike ④：provider worker 隔离 + 8 条一致性套件原型。
 *
 * 原型范围（不是生产实现）：worker_threads 内拦截 IO 模块、时钟/随机源，
 * 宿主校验 manifest/digest、schema、强度上限、provenance、输出上限、崩溃与超时隔离。
 * 8 条套件对应 PLAN §4.2；M4 的 shared/provider-abi.js 必须按契约重写。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { Worker } = require('worker_threads');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const { canonicalJson } = require(path.join(ROOT, 'shared', 'memory-snapshot'));
const WORKER = path.join(__dirname, 'fixtures', 'provider-worker.js');
const TZ_CHILD = path.join(__dirname, 'fixtures', 'provider-tz-child.js');

const STRENGTH_RANK = { unknown: 0, inferred: 1, weak: 2, strong: 3, verified: 4 };

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function providerSource(body) {
  return "'use strict';\nmodule.exports = { runProvider: function (snapshot, sources, manifest) {\n" + body + "\n} };\n";
}

const SOURCES = [
  { 'src/a.js': { text: 'function a() { return 1; }\n', sha256: 'sha256:' + sha256Hex('function a() { return 1; }\n'), bytes: 26 } },
  { 'src/b.js': { text: 'function b() { return 2; }\n', sha256: 'sha256:' + sha256Hex('function b() { return 2; }\n'), bytes: 26 } },
];

function writeProviders(dir) {
  const files = {
    'good.js': providerSource(`
  const crypto = require('crypto');
  const files = Object.keys(sources);
  const nodes = [];
  const edges = [];
  for (const file of files) {
    const sourceHash = 'sha256:' + crypto.createHash('sha256').update(sources[file].text, 'utf8').digest('hex');
    nodes.push({
      id: 'symbol:' + file + '#fn:main', type: 'Symbol', label: 'main', scope: 'file:' + file,
      status: 'declared', evidenceStrength: 'weak',
      provenance: { providerId: manifest.id, providerVersion: manifest.version, digest: manifest.digest, file, sourceHash },
    });
    edges.push({
      from: 'file:' + file, to: 'symbol:' + file + '#fn:main', type: 'affects',
      evidenceStrength: 'weak', scope: 'file:' + file,
      provenance: { providerId: manifest.id, providerVersion: manifest.version, digest: manifest.digest },
    });
  }
  return { nodes: nodes, edges: edges, warnings: [] };`),
    'io.js': providerSource(`
  const fs = require('fs');
  fs.readFileSync('provider.json', 'utf8');
  return { nodes: [], edges: [], warnings: [] };`),
    'random.js': providerSource(`
  Math.random();
  return { nodes: [], edges: [], warnings: [] };`),
    'clock.js': providerSource(`
  Date.now();
  return { nodes: [], edges: [], warnings: [] };`),
    'strong.js': providerSource(`
  return {
    nodes: [{
      id: 'symbol:src/a.js#fn:main', type: 'Symbol', label: 'main', scope: 'file:src/a.js',
      status: 'declared', evidenceStrength: 'strong',
      provenance: { providerId: manifest.id, providerVersion: manifest.version, digest: manifest.digest },
    }],
    edges: [],
    warnings: [],
  };`),
    'no-provenance.js': providerSource(`
  return {
    nodes: [{ id: 'symbol:src/a.js#fn:main', type: 'Symbol', label: 'main', scope: 'file:src/a.js', status: 'declared', evidenceStrength: 'weak' }],
    edges: [],
    warnings: [],
  };`),
    'crash.js': providerSource(`
  throw new Error('provider crashed');`),
    'slow.js': providerSource(`
  return new Promise(function () {});`),
  };
  const out = {};
  for (const name of Object.keys(files)) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, files[name], 'utf8');
    out[name] = file;
  }
  return out;
}

function metaOf(manifest) {
  const copy = {};
  for (const key of Object.keys(manifest)) if (key !== 'digest') copy[key] = manifest[key];
  return copy;
}

function computeDigest(manifest, entryBytes) {
  return 'sha256:' + sha256Hex(Buffer.concat([
    Buffer.from(canonicalJson(metaOf(manifest)), 'utf8'),
    entryBytes,
  ]));
}

function makeManifest(id, entryPath, overrides) {
  const base = Object.assign({
    abi: 'provider-abi/v1',
    id,
    version: '1.0.0',
    entry: path.basename(entryPath),
    runtime: 'node',
    inputs: [{ role: 'code', glob: 'src/**/*.js', maxBytes: 1048576 }],
    outputs: { nodeTypes: ['Symbol'], edgeTypes: ['affects'] },
    deterministic: true,
    maxStrength: 'weak',
    sandbox: 'worker',
    limits: { timeoutMs: 2000, maxNodes: 100, maxEdges: 200, maxOutputBytes: 65536, maxRssMb: 128 },
  }, overrides || {});
  const digest = computeDigest(base, fs.readFileSync(entryPath));
  return Object.assign({}, base, { digest });
}

function validateManifest(manifest, entryPath) {
  const required = ['abi', 'id', 'version', 'entry', 'runtime', 'inputs', 'outputs', 'deterministic', 'maxStrength', 'sandbox', 'limits', 'digest'];
  if (!manifest || typeof manifest !== 'object') return { ok: false, code: 'E_PROVIDER_MANIFEST', message: 'manifest missing' };
  for (const key of required) {
    if (manifest[key] === undefined) return { ok: false, code: 'E_PROVIDER_MANIFEST', message: 'missing ' + key };
  }
  if (manifest.abi !== 'provider-abi/v1') return { ok: false, code: 'E_PROVIDER_MANIFEST', message: 'unknown abi' };
  if (!Array.isArray(manifest.inputs) || !manifest.outputs || !Array.isArray(manifest.outputs.nodeTypes)
    || !Array.isArray(manifest.outputs.edgeTypes) || !manifest.limits) {
    return { ok: false, code: 'E_PROVIDER_MANIFEST', message: 'bad inputs/outputs/limits' };
  }
  const expected = computeDigest(manifest, fs.readFileSync(entryPath));
  if (manifest.digest !== expected) return { ok: false, code: 'E_PROVIDER_DIGEST', message: 'digest mismatch' };
  return { ok: true };
}

function validateResult(result, manifest) {
  if (!result || typeof result !== 'object' || !Array.isArray(result.nodes) || !Array.isArray(result.edges)
    || !Array.isArray(result.warnings)) {
    return { ok: false, code: 'E_PROVIDER_SCHEMA', message: 'result shape invalid' };
  }
  const limits = manifest.limits;
  if (result.nodes.length > limits.maxNodes || result.edges.length > limits.maxEdges) {
    return { ok: false, code: 'E_PROVIDER_LIMIT', message: 'node/edge count exceeds limits' };
  }
  if (Buffer.byteLength(JSON.stringify(result), 'utf8') > limits.maxOutputBytes) {
    return { ok: false, code: 'E_PROVIDER_LIMIT', message: 'output bytes exceed limit' };
  }
  const maxRank = STRENGTH_RANK[manifest.maxStrength];
  if (maxRank === undefined) return { ok: false, code: 'E_PROVIDER_MANIFEST', message: 'unknown maxStrength' };

  const checkProvenance = (item, where) => {
    const prov = item && item.provenance;
    if (!prov || typeof prov !== 'object') return { ok: false, code: 'E_PROVIDER_MISSING_PROVENANCE', message: where + ' missing provenance' };
    if (prov.providerId !== manifest.id || prov.providerVersion !== manifest.version || prov.digest !== manifest.digest) {
      return { ok: false, code: 'E_PROVIDER_MISSING_PROVENANCE', message: where + ' provenance mismatch' };
    }
    return null;
  };
  const checkStrength = (item, where) => {
    const rank = STRENGTH_RANK[item && item.evidenceStrength];
    if (rank === undefined) return { ok: false, code: 'E_PROVIDER_SCHEMA', message: where + ' strength invalid' };
    if (rank > maxRank) return { ok: false, code: 'E_PROVIDER_STRENGTH', message: where + ' exceeds maxStrength' };
    return null;
  };

  for (let i = 0; i < result.nodes.length; i++) {
    const node = result.nodes[i];
    const where = 'nodes[' + i + ']';
    if (!node || typeof node !== 'object' || typeof node.id !== 'string' || !node.id
      || manifest.outputs.nodeTypes.indexOf(node.type) === -1) {
      return { ok: false, code: 'E_PROVIDER_SCHEMA', message: where + ' schema invalid' };
    }
    const strengthError = checkStrength(node, where);
    if (strengthError) return strengthError;
    const provError = checkProvenance(node, where);
    if (provError) return provError;
  }
  for (let i = 0; i < result.edges.length; i++) {
    const edge = result.edges[i];
    const where = 'edges[' + i + ']';
    if (!edge || typeof edge !== 'object' || typeof edge.from !== 'string' || typeof edge.to !== 'string'
      || manifest.outputs.edgeTypes.indexOf(edge.type) === -1) {
      return { ok: false, code: 'E_PROVIDER_SCHEMA', message: where + ' schema invalid' };
    }
    const strengthError = checkStrength(edge, where);
    if (strengthError) return strengthError;
    const provError = checkProvenance(edge, where);
    if (provError) return provError;
  }
  return { ok: true };
}

function runWorker(entryPath, manifest, sources) {
  const manifestCheck = validateManifest(manifest, entryPath);
  if (!manifestCheck.ok) return Promise.resolve(manifestCheck);
  const timeoutMs = Math.min(manifest.limits.timeoutMs || 2000, 5000);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const worker = new Worker(WORKER, {
      workerData: {
        providerEntry: entryPath,
        manifest,
        snapshot: { clock: '2026-12-19T00:00:00+08:00' },
        sources,
      },
    });
    const timer = setTimeout(() => {
      worker.terminate().catch(() => {});
      finish({ ok: false, code: 'E_PROVIDER_TIMEOUT', message: 'worker timed out' });
    }, timeoutMs);
    worker.on('message', (message) => {
      worker.terminate().catch(() => {});
      if (!message.ok) finish(message);
      else {
        const checked = validateResult(message.result, manifest);
        finish(checked.ok ? { ok: true, result: message.result } : checked);
      }
    });
    worker.on('error', (error) => finish({ ok: false, code: 'E_PROVIDER_CRASH', message: error.message }));
    worker.on('exit', (code) => {
      if (code !== 0) finish({ ok: false, code: 'E_PROVIDER_CRASH', message: 'worker exited ' + code });
    });
  });
}

function sortedResult(result) {
  const nodes = result.nodes.slice().sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const edges = result.edges.slice().sort((a, b) => {
    const ka = a.from + '|' + a.to + '|' + a.type;
    const kb = b.from + '|' + b.to + '|' + b.type;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return { nodes, edges, warnings: result.warnings };
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-spike04-'));
  try {
    const files = writeProviders(dir);
    const goodManifest = makeManifest('cp.spike.good', files['good.js']);
    const sources = Object.assign({}, SOURCES[0], SOURCES[1]);

    // 1. 确定性：连跑两次字节一致；TZ=UTC 与 TZ=Asia/Shanghai 子进程输出一致。
    const run1 = await runWorker(files['good.js'], goodManifest, sources);
    const run2 = await runWorker(files['good.js'], goodManifest, sources);
    assert.strictEqual(run1.ok, true, 'good provider must pass: ' + JSON.stringify(run1));
    assert.strictEqual(run2.ok, true);
    const canonical1 = canonicalJson(run1.result);
    assert.strictEqual(canonicalJson(run2.result), canonical1, 'determinism: two runs must match');
    const tzArgs = [TZ_CHILD, files['good.js'], JSON.stringify(goodManifest), JSON.stringify(sources)];
    const tzUtc = execFileSync(process.execPath, tzArgs, { cwd: ROOT, env: Object.assign({}, process.env, { TZ: 'UTC' }), encoding: 'utf8' });
    const tzShanghai = execFileSync(process.execPath, tzArgs, { cwd: ROOT, env: Object.assign({}, process.env, { TZ: 'Asia/Shanghai' }), encoding: 'utf8' });
    assert.strictEqual(tzUtc, tzShanghai, 'TZ must not change provider output');

    // 2. 顺序无关：反转 sources 键顺序，排序后集合字节一致。
    const reversed = {};
    for (const key of Object.keys(sources).reverse()) reversed[key] = sources[key];
    const reversedRun = await runWorker(files['good.js'], goodManifest, reversed);
    assert.strictEqual(reversedRun.ok, true);
    assert.strictEqual(canonicalJson(sortedResult(reversedRun.result)), canonicalJson(sortedResult(run1.result)),
      'source order must not change the sorted result set');

    // 3. schema 合规。
    assert.strictEqual(run1.result.nodes.length, 2);
    assert.strictEqual(run1.result.edges.length, 2);
    for (const node of run1.result.nodes) {
      assert.ok(goodManifest.outputs.nodeTypes.indexOf(node.type) !== -1);
      assert.ok(/^symbol:src\/[ab]\.js#fn:main$/.test(node.id));
    }
    for (const edge of run1.result.edges) {
      assert.ok(goodManifest.outputs.edgeTypes.indexOf(edge.type) !== -1);
      assert.strictEqual(edge.type, 'affects');
    }

    // 4. 强度上限：good 全量 ≤ weak；注入 strong 必 E_PROVIDER_STRENGTH。
    for (const node of run1.result.nodes) assert.ok(STRENGTH_RANK[node.evidenceStrength] <= STRENGTH_RANK[goodManifest.maxStrength]);
    const strongManifest = makeManifest('cp.spike.strong', files['strong.js']);
    const strongRun = await runWorker(files['strong.js'], strongManifest, sources);
    assert.strictEqual(strongRun.ok, false);
    assert.strictEqual(strongRun.code, 'E_PROVIDER_STRENGTH');

    // 5. provenance：good 的每个节点/边都带 manifest 三元组；缺 provenance 必 E_PROVIDER_MISSING_PROVENANCE。
    const noProvManifest = makeManifest('cp.spike.noprov', files['no-provenance.js']);
    const noProvRun = await runWorker(files['no-provenance.js'], noProvManifest, sources);
    assert.strictEqual(noProvRun.ok, false);
    assert.strictEqual(noProvRun.code, 'E_PROVIDER_MISSING_PROVENANCE');

    // 6. 空输入：sources = {} → 空结果且不抛错。
    const emptyRun = await runWorker(files['good.js'], goodManifest, {});
    assert.strictEqual(emptyRun.ok, true);
    assert.deepStrictEqual(emptyRun.result, { nodes: [], edges: [], warnings: [] });

    // 7. IO 探针：require('fs') 必 E_PROVIDER_IO。
    const ioManifest = makeManifest('cp.spike.io', files['io.js']);
    const ioRun = await runWorker(files['io.js'], ioManifest, sources);
    assert.strictEqual(ioRun.ok, false);
    assert.strictEqual(ioRun.code, 'E_PROVIDER_IO');

    // 8. 时钟/随机：Math.random / Date.now 必 E_PROVIDER_NONDETERMINISTIC。
    const randomManifest = makeManifest('cp.spike.random', files['random.js']);
    const randomRun = await runWorker(files['random.js'], randomManifest, sources);
    assert.strictEqual(randomRun.ok, false);
    assert.strictEqual(randomRun.code, 'E_PROVIDER_NONDETERMINISTIC');
    const clockManifest = makeManifest('cp.spike.clock', files['clock.js']);
    const clockRun = await runWorker(files['clock.js'], clockManifest, sources);
    assert.strictEqual(clockRun.ok, false);
    assert.strictEqual(clockRun.code, 'E_PROVIDER_NONDETERMINISTIC');

    // 额外：崩溃/超时隔离、digest 与 manifest 校验。
    const crashManifest = makeManifest('cp.spike.crash', files['crash.js']);
    const crashRun = await runWorker(files['crash.js'], crashManifest, sources);
    assert.strictEqual(crashRun.ok, false);
    assert.strictEqual(crashRun.code, 'E_PROVIDER_CRASH');
    const slowManifest = makeManifest('cp.spike.slow', files['slow.js'], { limits: { timeoutMs: 150, maxNodes: 100, maxEdges: 200, maxOutputBytes: 65536, maxRssMb: 128 } });
    const slowRun = await runWorker(files['slow.js'], slowManifest, sources);
    assert.strictEqual(slowRun.ok, false);
    assert.strictEqual(slowRun.code, 'E_PROVIDER_TIMEOUT');
    const badDigest = Object.assign({}, goodManifest, { digest: 'sha256:' + '0'.repeat(64) });
    const digestRun = await runWorker(files['good.js'], badDigest, sources);
    assert.strictEqual(digestRun.ok, false);
    assert.strictEqual(digestRun.code, 'E_PROVIDER_DIGEST');
    const badManifest = await runWorker(files['good.js'], {}, sources);
    assert.strictEqual(badManifest.ok, false);
    assert.strictEqual(badManifest.code, 'E_PROVIDER_MANIFEST');

    return {
      name: '04-provider-worker-abi',
      ok: true,
      scope: 'worker_threads prototype; not a security sandbox; M4 rewrites against provider-abi/v1',
      suites: {
        determinism: true,
        tzIndependence: true,
        orderIndependence: true,
        schemaCompliance: true,
        strengthCap: true,
        provenance: true,
        emptyInput: true,
        ioProbe: true,
        clockAndRandom: true,
      },
      extra: {
        crashIsolated: true,
        timeoutIsolated: true,
        digestChecked: true,
        manifestChecked: true,
      },
      goodDigest: run1.result.nodes.length + ' nodes / ' + run1.result.edges.length + ' edges',
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { run };

if (require.main === module) {
  run().then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => { console.error(error && error.stack || String(error)); process.exit(1); });
}
