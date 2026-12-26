'use strict';

/**
 * Provider worker（worker_threads 入口 + 确定性/IO 守卫）。
 *
 * `sandbox: "worker"` 是声明而非安全边界：守卫用于拦住非确定性/直接 IO 并给出稳定错误码。
 * 本文件不 require 任何仓库模块（尤其不能在顶层间接 require('fs')）。
 */

const { parentPort, workerData, isMainThread } = require('worker_threads');
const Module = require('module');

function providerError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function denyNonDet(name) {
  return function denied() {
    throw providerError('E_PROVIDER_NONDETERMINISTIC', name + ' is not allowed inside provider worker');
  };
}

function installGuards() {
  if (global.__cpProviderGuardsInstalled) return;
  global.__cpProviderGuardsInstalled = true;

  const originalLoad = Module._load;
  const forbidden = new Set([
    'fs', 'node:fs', 'fs/promises', 'node:fs/promises',
    'child_process', 'node:child_process',
    'net', 'node:net', 'http', 'node:http', 'https', 'node:https',
    'tls', 'node:tls', 'dgram', 'node:dgram', 'worker_threads', 'node:worker_threads',
  ]);
  Module._load = function guardedLoad(request) {
    if (forbidden.has(request)) throw providerError('E_PROVIDER_IO', 'module ' + request + ' is not allowed');
    if (request === 'crypto' || request === 'node:crypto') {
      const real = originalLoad.apply(this, arguments);
      const wrapped = Object.create(real);
      const denyRandom = (name) => () => { throw providerError('E_PROVIDER_IO', 'crypto.' + name + ' is not allowed'); };
      wrapped.randomBytes = denyRandom('randomBytes');
      wrapped.randomFillSync = denyRandom('randomFillSync');
      wrapped.randomFill = denyRandom('randomFill');
      wrapped.randomUUID = denyRandom('randomUUID');
      wrapped.randomInt = denyRandom('randomInt');
      return wrapped;
    }
    return originalLoad.apply(this, arguments);
  };

  Math.random = denyNonDet('Math.random');
  const RealDate = Date;
  const denyNow = denyNonDet('Date.now');
  global.Date = new Proxy(RealDate, {
    apply() { throw providerError('E_PROVIDER_NONDETERMINISTIC', 'Date() is not allowed'); },
    construct(target, args) {
      if (args.length === 0) throw providerError('E_PROVIDER_NONDETERMINISTIC', 'new Date() is not allowed');
      return Reflect.construct(target, args);
    },
    get(target, prop, receiver) {
      if (prop === 'now') return denyNow;
      return Reflect.get(target, prop, receiver);
    },
  });
  if (global.performance && typeof global.performance.now === 'function') {
    global.performance.now = denyNonDet('performance.now');
  }
  if (process.hrtime) {
    const denyHrtime = denyNonDet('process.hrtime');
    process.hrtime = denyHrtime;
    process.hrtime.bigint = denyHrtime;
  }
  if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
    try {
      global.crypto.getRandomValues = () => { throw providerError('E_PROVIDER_IO', 'crypto.getRandomValues is not allowed'); };
    } catch (e) { /* 部分 Node 版本 getter-only，忽略 */ }
  }
}

function freezeSources(sources) {
  const out = {};
  for (const key of Object.keys(sources || {})) {
    const s = sources[key] || {};
    out[key] = Object.freeze({ text: String(s.text || ''), sha256: s.sha256 || '', bytes: s.bytes });
  }
  return Object.freeze(out);
}

async function executeProviderTask(data) {
  installGuards();
  const mod = require(data.providerEntry);
  const fn = typeof mod === 'function' ? mod : mod && mod.runProvider;
  if (typeof fn !== 'function') throw providerError('E_PROVIDER_SCHEMA', 'provider entry must export runProvider function');
  const snapshot = Object.freeze(Object.assign({}, data.snapshot || {}));
  const sources = freezeSources(data.sources);
  const manifest = Object.freeze(Object.assign({}, data.manifest));
  const result = await Promise.resolve(fn(snapshot, sources, manifest));
  const maxRssMb = manifest.limits && manifest.limits.maxRssMb;
  if (typeof maxRssMb === 'number' && maxRssMb > 0) {
    // worker_threads 共享进程地址空间，process.memoryUsage().rss 报的是整个宿主进程的 RSS：
    // 长测试套件跑完后宿主 RSS 增长会让每个新 worker 误报 E_PROVIDER_LIMIT。
    // 改用当前 worker isolate 的 V8 堆用量衡量 provider 自身内存，保留 maxRssMb / E_PROVIDER_LIMIT 契约。
    const usedHeapMb = require('v8').getHeapStatistics().used_heap_size / (1024 * 1024);
    if (usedHeapMb > maxRssMb) {
      throw providerError('E_PROVIDER_LIMIT', 'worker heap exceeds maxRssMb=' + maxRssMb);
    }
  }
  return result;
}

if (!isMainThread && workerData && workerData.cpProviderRun === true) {
  // 保活定时器：防止"返回未决 Promise 但事件循环无句柄"导致 worker 提前 exit 0（应交给宿主超时判 E_PROVIDER_TIMEOUT）
  const keepAlive = setInterval(() => {}, 1000);
  executeProviderTask(workerData).then(
    (result) => {
      clearInterval(keepAlive);
      parentPort.postMessage({ ok: true, result });
    },
    (error) => {
      clearInterval(keepAlive);
      const code = error && typeof error.code === 'string' && /^E_PROVIDER_/.test(error.code) ? error.code : 'E_PROVIDER_CRASH';
      parentPort.postMessage({ ok: false, code, message: (error && error.message) || String(error) });
    }
  );
}

module.exports = { installGuards, executeProviderTask };
