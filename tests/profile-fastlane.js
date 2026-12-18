#!/usr/bin/env node
'use strict';

/**
 * Xi Fast Lane 可复现基准（3.9 M5，手工脚本，不进 npm test）
 *
 * 用法：
 *   node tests/profile-fastlane.js
 *   node tests/profile-fastlane.js --sizes 100,500,2000
 *   node tests/profile-fastlane.js --json
 *
 * 每个规模都造两个逐字节相同的口袋，一个走快路径、一个用 `CP_LITE_FAST=0` 强制
 * 走 3.8 的全量路径：
 *   - 结果必须逐字节 / 逐字段相同（parity 列，写死在本脚本断言里，不平就退出 1）；
 *   - 耗时只是同机现测中位数（交替 5 次），用来对照，不冒充跨机基准；
 *   - 读审计的 scannedBytes / totalBytes 取自快路径返回值，是确定性的。
 *
 * 默认规模 100 / 500 / 2000 KiB。快路径 append 的门槛是 64 KiB
 * （lite/lib/fastlane.js FAST_TAIL_BYTES），低于它的规模只会测到全量路径。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ISOLATED_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-fastlane-bench-hub-'));
if (!process.env.CONTEXTPOCKET_HOME) process.env.CONTEXTPOCKET_HOME = ISOLATED_HOME;

const { bootstrap } = require(path.join(ROOT, 'lite', 'lib', 'bootstrap'));
const writer = require(path.join(ROOT, 'lite', 'lib', 'writer'));
const query = require(path.join(ROOT, 'lite', 'lib', 'query'));

const ARGV = process.argv.slice(2);
const JSON_OUT = ARGV.includes('--json');
const sizeIndex = ARGV.indexOf('--sizes');
const SIZES_KB = sizeIndex !== -1 && ARGV[sizeIndex + 1]
  ? ARGV[sizeIndex + 1].split(',').map(Number).filter((n) => Number.isFinite(n) && n > 0)
  : [100, 500, 2000];

const BLOCKS_PER_SESSION = 40;
const PAST_DATE = '2000-01-01';
const tmpDirs = [ISOLATED_HOME];

function makePocket(tag) {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-fastlane-bench-' + tag + '-'));
  tmpDirs.push(projectDir);
  fs.writeFileSync(path.join(projectDir, 'app.js'), '// bench source\n');
  return bootstrap(projectDir).pocketDir;
}

function blockText(id) {
  return '## T' + id + ' · fast lane bench #' + id + ' · [bench]\n' +
    '--- WHEN: 2026-11-15 09:00 → 2026-11-15 10:00 ---\n' +
    '\n' +
    '### User\n' +
    '- 请记录第 ' + id + ' 轮\n' +
    '\n' +
    '### Action\n' +
    '- 写 log.md 的第 ' + id + ' 块\n' +
    '\n';
}

function buildLog(pocketDir, targetBytes) {
  const head = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8').replace(/\n+$/, '') + '\n';
  const parts = [head];
  let bytes = Buffer.byteLength(head, 'utf8');
  let id = 1;
  let sinceSession = BLOCKS_PER_SESSION;
  while (bytes < targetBytes) {
    if (sinceSession >= BLOCKS_PER_SESSION) {
      const sep = '\n--- SESSION: ' + PAST_DATE + ' ---\n\n';
      parts.push(sep);
      bytes += sep.length;
      sinceSession = 0;
    }
    const block = blockText(id);
    parts.push(block);
    bytes += Buffer.byteLength(block, 'utf8');
    id++;
    sinceSession++;
  }
  fs.writeFileSync(path.join(pocketDir, 'log.md'), parts.join(''), 'utf8');
  return { blocks: id - 1, bytes: bytes };
}

function withFast(value, fn) {
  const previous = process.env.CP_LITE_FAST;
  if (value === undefined) delete process.env.CP_LITE_FAST;
  else process.env.CP_LITE_FAST = value;
  try {
    return fn();
  } finally {
    if (previous === undefined) delete process.env.CP_LITE_FAST;
    else process.env.CP_LITE_FAST = previous;
  }
}

function withoutRead(value) {
  if (value === null || typeof value !== 'object') return value;
  const out = Object.assign({}, value);
  delete out.read;
  return out;
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function msOf(ns) {
  return Math.round(Number(ns) / 1e4) / 100;
}

function timeNs(fn) {
  const t0 = process.hrtime.bigint();
  const result = fn();
  const t1 = process.hrtime.bigint();
  return { ns: Number(t1 - t0), result: result };
}

function assertEqual(a, b, message) {
  // 字段语义逐项相同即可；键顺序在快慢路径构造对象时可能不同。
  if (!require('util').isDeepStrictEqual(a, b)) {
    throw new Error(message + '\n  fast=' + JSON.stringify(a).slice(0, 300) + '\n  full=' + JSON.stringify(b).slice(0, 300));
  }
}

function benchSize(sizeKb) {
  const targetBytes = sizeKb * 1024;
  const fastPocket = makePocket('fast-' + sizeKb);
  const slowPocket = makePocket('slow-' + sizeKb);
  const meta = buildLog(fastPocket, targetBytes);
  buildLog(slowPocket, targetBytes);

  // ---- 追加：快路径 vs 全量重写，结果逐字节相同 ----
  const fastAppendTimes = [];
  const slowAppendTimes = [];
  for (let round = 1; round <= 3; round++) {
    const block = {
      gist: 'fast lane bench append #' + round,
      tags: ['bench'],
      user: ['请记录基准追加 #' + round],
      action: ['写 log.md 的第 ' + (meta.blocks + round) + ' 块'],
      when: '2026-11-15 09:00 → 10:00',
    };
    const fastRun = timeNs(() => withFast(undefined, () => writer.appendLogBlock(fastPocket, block)));
    const slowRun = timeNs(() => withFast('0', () => writer.appendLogBlock(slowPocket, block)));
    if (fastRun.result.appendPath !== 'fast') {
      throw new Error('size ' + sizeKb + ' KiB: append must take the fast path, got ' + fastRun.result.appendPath);
    }
    if (slowRun.result.appendPath !== 'full') {
      throw new Error('size ' + sizeKb + ' KiB: CP_LITE_FAST=0 must take the full path, got ' + slowRun.result.appendPath);
    }
    fastAppendTimes.push(fastRun.ns);
    slowAppendTimes.push(slowRun.ns);
  }
  const fastLog = fs.readFileSync(path.join(fastPocket, 'log.md'), 'utf8');
  const slowLog = fs.readFileSync(path.join(slowPocket, 'log.md'), 'utf8');
  if (fastLog !== slowLog) throw new Error('size ' + sizeKb + ' KiB: fast append log.md differs from full rewrite');
  const fastIndex = fs.readFileSync(path.join(fastPocket, 'index.md'), 'utf8');
  const slowIndex = fs.readFileSync(path.join(slowPocket, 'index.md'), 'utf8');
  if (fastIndex !== slowIndex) throw new Error('size ' + sizeKb + ' KiB: fast append index.md differs from full rewrite');

  // ---- 精确读取：只解析 1 块 vs 全量解析 ----
  const targetId = Math.max(1, Math.floor(meta.blocks * 0.37));
  const exactFastTimes = [];
  const exactSlowTimes = [];
  let exactFastAudit = null;
  let exactSlowAudit = null;
  for (let round = 0; round < 5; round++) {
    const fastRun = timeNs(() => withFast(undefined, () => query.recall(fastPocket, targetId)));
    const slowRun = timeNs(() => withFast('0', () => query.recall(fastPocket, targetId)));
    assertEqual(withoutRead(fastRun.result), withoutRead(slowRun.result), 'size ' + sizeKb + ' KiB: recall must match field by field');
    exactFastTimes.push(fastRun.ns);
    exactSlowTimes.push(slowRun.ns);
    exactFastAudit = fastRun.result.read;
    exactSlowAudit = slowRun.result.read;
  }

  // ---- 窗口读取：只解析这一页 vs 全量解析 ----
  const windowFastTimes = [];
  const windowSlowTimes = [];
  let windowFastAudit = null;
  let windowSlowAudit = null;
  for (let round = 0; round < 5; round++) {
    const fastRun = timeNs(() => withFast(undefined, () => query.recallWindow(fastPocket, { limit: 5, offset: 0 })));
    const slowRun = timeNs(() => withFast('0', () => query.recallWindow(fastPocket, { limit: 5, offset: 0 })));
    assertEqual(withoutRead(fastRun.result), withoutRead(slowRun.result), 'size ' + sizeKb + ' KiB: recallWindow must match field by field');
    windowFastTimes.push(fastRun.ns);
    windowSlowTimes.push(slowRun.ns);
    windowFastAudit = fastRun.result.read;
    windowSlowAudit = slowRun.result.read;
  }

  return {
    sizeKb: sizeKb,
    logBytes: Buffer.byteLength(fastLog, 'utf8'),
    blocks: meta.blocks + 3,
    appendFastMs: msOf(median(fastAppendTimes)),
    appendFullMs: msOf(median(slowAppendTimes)),
    exactFastMs: msOf(median(exactFastTimes)),
    exactFullMs: msOf(median(exactSlowTimes)),
    exactFastPath: exactFastAudit && exactFastAudit.path,
    exactFastParsed: exactFastAudit && exactFastAudit.parsedBlocks,
    exactFullParsed: exactSlowAudit && exactSlowAudit.parsedBlocks,
    windowFastMs: msOf(median(windowFastTimes)),
    windowFullMs: msOf(median(windowSlowTimes)),
    windowFastPath: windowFastAudit && windowFastAudit.path,
    windowFastParsed: windowFastAudit && windowFastAudit.parsedBlocks,
    windowFullParsed: windowSlowAudit && windowSlowAudit.parsedBlocks,
    parity: 'OK',
  };
}

function main() {
  const report = {
    node: process.version,
    platform: process.platform + ' ' + process.arch,
    cpu: (os.cpus()[0] && os.cpus()[0].model) || 'unknown',
    rows: [],
  };
  console.log('FastLaneBench · node ' + report.node + ' · ' + report.platform + ' · ' + report.cpu);
  console.log('');
  console.log('| log KiB | blocks | append fast ms | append full ms | exact fast ms | exact full ms | exact parsed fast/full | window fast ms | window full ms | window parsed fast/full | parity |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const sizeKb of SIZES_KB) {
    const row = benchSize(sizeKb);
    report.rows.push(row);
    console.log('| ' + row.sizeKb + ' | ' + row.blocks + ' | ' + row.appendFastMs + ' | ' + row.appendFullMs
      + ' | ' + row.exactFastMs + ' | ' + row.exactFullMs + ' | ' + row.exactFastParsed + '/' + row.exactFullParsed
      + ' | ' + row.windowFastMs + ' | ' + row.windowFullMs + ' | ' + row.windowFastParsed + '/' + row.windowFullParsed
      + ' | ' + row.parity + ' |');
  }
  if (JSON_OUT) {
    console.log('');
    console.log(JSON.stringify(report, null, 2));
  }
}

try {
  main();
} finally {
  for (const dir of tmpDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 临时目录交给 OS 回收 */ }
  }
}