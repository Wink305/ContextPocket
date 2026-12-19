'use strict';

/**
 * M0 spike ④ 的 provider worker 原型（worker_threads）。
 *
 * 这是隔离/确定性守卫的**原型**，不是安全沙箱：它演示在 worker 内拦截 IO 模块、
 * 时钟/随机源与崩溃/超时隔离，M4 的 shared/provider-worker.js 需按 provider-abi/v1 重写。
 */

const { parentPort, workerData } = require('worker_threads');
const Module = require('module');

function providerError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function installGuards() {
  const originalLoad = Module._load;
  const forbidden = new Set([
    'fs', 'node:fs', 'fs/promises', 'node:fs/promises',
    'child_process', 'node:child_process',
    'net', 'node:net', 'http', 'node:http', 'https', 'node:https',
    'tls', 'node:tls', 'dgram', 'node:dgram',
  ]);
  Module._load = function guardedLoad(request) {
    if (forbidden.has(request)) throw providerError('E_PROVIDER_IO', 'module ' + request + ' is not allowed');
    if (request === 'crypto' || request === 'node:crypto') {
      const real = originalLoad.apply(this, arguments);
      const wrapped = Object.create(real);
      const deny = (name) => () => { throw providerError('E_PROVIDER_IO', 'crypto.' + name + ' is not allowed'); };
      wrapped.randomBytes = deny('randomBytes');
      wrapped.randomFillSync = deny('randomFillSync');
      wrapped.randomFill = deny('randomFill');
      wrapped.randomUUID = deny('randomUUID');
      wrapped.randomInt = deny('randomInt');
      return wrapped;
    }
    return originalLoad.apply(this, arguments);
  };

  Math.random = () => { throw providerError('E_PROVIDER_NONDETERMINISTIC', 'Math.random is not allowed'); };
  const RealDate = Date;
  global.Date = class GuardedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) throw providerError('E_PROVIDER_NONDETERMINISTIC', 'new Date() is not allowed');
      super(...args);
    }
    static now() { throw providerError('E_PROVIDER_NONDETERMINISTIC', 'Date.now is not allowed'); }
  };
  if (global.performance && typeof global.performance.now === 'function') {
    global.performance.now = () => { throw providerError('E_PROVIDER_NONDETERMINISTIC', 'performance.now is not allowed'); };
  }
  if (process.hrtime) {
    const denyHrtime = () => { throw providerError('E_PROVIDER_NONDETERMINISTIC', 'process.hrtime is not allowed'); };
    process.hrtime = denyHrtime;
    process.hrtime.bigint = denyHrtime;
  }
}

(async () => {
  try {
    installGuards();
    const mod = require(workerData.providerEntry);
    const fn = typeof mod === 'function' ? mod : mod.runProvider;
    if (typeof fn !== 'function') throw providerError('E_PROVIDER_SCHEMA', 'provider has no runProvider');
    const result = await fn(workerData.snapshot, workerData.sources, workerData.manifest);
    parentPort.postMessage({ ok: true, result });
  } catch (error) {
    const code = error && error.code && /^E_PROVIDER_/.test(error.code) ? error.code : 'E_PROVIDER_CRASH';
    parentPort.postMessage({ ok: false, code, message: (error && error.message) || String(error) });
  }
})();
