'use strict';

/**
 * Provider 宿主（主线程）：清单/digest/lock 校验、快照物化、worker 生命周期与结果验收。
 *
 * 主线程从不 require provider 入口；provider 失败只记该次投影 status:"failed"，不退出进程。
 * `sandbox: "worker"` 是声明，不是安全边界。
 */

const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const {
  validateProviderManifest, computeProviderDigest, materializeInputs, validateProviderOutput,
} = require('./provider-abi');

function readLockFile(lockPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed.providers || parsed) : {};
  } catch (e) {
    if (e && e.code === 'ENOENT') return {};
    throw e;
  }
}

/**
 * 从目录加载 provider.json 并校验 entry digest 与 providers.lock.json。
 * 返回 { ok, provider?: { manifest, digest, dir, entryPath }, code?, message? }。
 */
function loadProvider(providerDir, options) {
  const opts = options || {};
  const manifestPath = path.basename(providerDir) === 'provider.json' ? providerDir : path.join(providerDir, 'provider.json');
  const dir = path.dirname(manifestPath);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return { ok: false, code: 'E_PROVIDER_MANIFEST', message: 'cannot read provider.json: ' + e.message };
  }
  const errors = validateProviderManifest(raw);
  if (errors.length > 0) {
    return { ok: false, code: 'E_PROVIDER_MANIFEST', message: errors.map((e) => e.code + ' (' + e.message + ')').join('; ') };
  }
  const entryPath = path.resolve(dir, raw.entry);
  if (entryPath.indexOf(path.resolve(dir) + path.sep) !== 0) {
    return { ok: false, code: 'E_PROVIDER_MANIFEST', message: 'entry escapes provider directory' };
  }
  let entryBytes;
  try {
    entryBytes = fs.readFileSync(entryPath);
  } catch (e) {
    return { ok: false, code: 'E_PROVIDER_MANIFEST', message: 'cannot read provider entry: ' + e.message };
  }
  const digest = computeProviderDigest(raw, entryBytes);
  const lock = opts.lock || null;
  if (lock && lock[raw.id]) {
    if (lock[raw.id].version !== raw.version || lock[raw.id].digest !== digest) {
      return { ok: false, code: 'E_PROVIDER_DIGEST', message: 'providers.lock.json mismatch for ' + raw.id };
    }
  }
  const runtimeManifest = Object.assign({}, raw, { digest });
  return { ok: true, provider: { manifest: runtimeManifest, digest, dir, entryPath } };
}

function defaultWorkerPath() {
  return path.join(__dirname, 'provider-worker.js');
}

/** 在 worker 中运行单个 provider；永不抛异常，失败返回稳定 code。 */
function runOneProvider(provider, snapshot, sources, options) {
  const opts = options || {};
  const manifest = provider.manifest;
  const digest = provider.digest || manifest.digest;
  const materialized = materializeInputs(manifest, sources || {});
  if (!materialized.ok) {
    return Promise.resolve({ ok: false, status: 'failed', providerId: manifest.id, code: materialized.code, message: materialized.message });
  }
  const timeoutMs = (manifest.limits && manifest.limits.timeoutMs) || opts.timeoutMs || 5000;
  const workerPath = opts.workerPath || defaultWorkerPath();
  const snap = Object.assign({ clock: null }, snapshot || {});

  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(Object.assign({ providerId: manifest.id }, value));
    };
    let worker;
    try {
      worker = new Worker(workerPath, {
        workerData: {
          cpProviderRun: true,
          providerEntry: provider.entryPath,
          manifest: Object.assign({}, manifest, { digest }),
          snapshot: snap,
          sources: materialized.sources,
        },
      });
    } catch (e) {
      finish({ ok: false, status: 'failed', code: 'E_PROVIDER_CRASH', message: e.message });
      return;
    }
    timer = setTimeout(() => {
      worker.terminate().catch(() => {});
      finish({ ok: false, status: 'failed', code: 'E_PROVIDER_TIMEOUT', message: 'worker timed out after ' + timeoutMs + 'ms' });
    }, timeoutMs);
    let received = false;
    worker.on('message', (message) => {
      received = true;
      worker.terminate().catch(() => {});
      if (!message || !message.ok) {
        finish({
          ok: false, status: 'failed',
          code: (message && message.code) || 'E_PROVIDER_CRASH',
          message: (message && message.message) || 'provider failed',
        });
        return;
      }
      const checked = validateProviderOutput(message.result, manifest, digest);
      if (!checked.ok) {
        finish({ ok: false, status: 'failed', code: checked.code, message: checked.message });
      } else {
        finish({ ok: true, status: 'ok', result: checked.result });
      }
    });
    worker.on('error', (error) => {
      worker.terminate().catch(() => {});
      finish({ ok: false, status: 'failed', code: 'E_PROVIDER_CRASH', message: (error && error.message) || 'worker error' });
    });
    worker.on('exit', (code) => {
      if (!received) finish({ ok: false, status: 'failed', code: 'E_PROVIDER_CRASH', message: 'worker exited with code ' + code });
    });
  });
}

/** 依次运行多个 provider 并确定性汇总；单个失败不影响其余。 */
async function runProviders(providers, snapshot, sources, options) {
  const diagnostics = [];
  const results = [];
  for (const provider of providers) {
    const run = await runOneProvider(provider, snapshot, sources, options);
    results.push(run);
    diagnostics.push({
      providerId: run.providerId,
      status: run.status,
      code: run.ok ? null : run.code,
      message: run.ok ? null : run.message,
      nodeCount: run.ok ? run.result.nodes.length : 0,
      edgeCount: run.ok ? run.result.edges.length : 0,
      warnings: run.ok ? run.result.warnings.length : 0,
    });
  }
  const nodeMap = new Map();
  const edgeMap = new Map();
  for (const run of results) {
    if (!run.ok) continue;
    for (const node of run.result.nodes) if (!nodeMap.has(node.id)) nodeMap.set(node.id, node);
    for (const edge of run.result.edges) {
      const key = edge.from + '|' + edge.to + '|' + edge.type;
      if (!edgeMap.has(key)) edgeMap.set(key, edge);
    }
  }
  const nodes = Array.from(nodeMap.values()).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const edges = Array.from(edgeMap.values()).sort((a, b) => {
    const ka = a.from + '|' + a.to + '|' + a.type;
    const kb = b.from + '|' + b.to + '|' + b.type;
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  return { ok: diagnostics.every((d) => d.status === 'ok'), results, diagnostics, nodes, edges };
}

module.exports = {
  readLockFile,
  loadProvider,
  runOneProvider,
  runProviders,
};
