'use strict';

/**
 * M0 spike ④ 的 TZ 子进程探针：直接调用 provider 并按 canonicalJson 输出。
 * 用法：node provider-tz-child.js <providerEntry> <manifestJson> <sourcesJson>
 */

const { canonicalJson } = require('../../../shared/memory-snapshot');

const providerEntry = process.argv[2];
const manifest = JSON.parse(process.argv[3]);
const sources = JSON.parse(process.argv[4]);
const mod = require(providerEntry);
const fn = typeof mod === 'function' ? mod : mod.runProvider;
const result = fn({ clock: '2026-12-19T00:00:00+08:00' }, sources, manifest);
process.stdout.write(canonicalJson(result));
