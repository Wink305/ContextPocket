#!/usr/bin/env node
'use strict';

/**
 * 真实脱敏项目对照（3.9 M5，手工脚本，不进 npm test）
 *
 * 用法：
 *   node tests/profile-real-project.js <projectDir> [--json] [--keep]
 *
 * 做什么（全部在 os.tmpdir() 的副本里做，原项目一个字节都不写）：
 *   1. 复制真实项目的文本文件到临时目录，按固定规则脱敏（密钥形状 / 邮箱 / 用户名路径），
 *      只报告命中次数，不打印命中的原文；
 *   2. 在这份脱敏副本里 bootstrap 一个真实口袋，把项目自己的日期工作记录
 *      （`YYYY-MM-DD.md` 里的条目）逐条写成 T-block；把 README 里的真实项目约束
 *      写成 absolute.md 的 🔒 硬约束；
 *   3. 跑 Quan 的 graph rebuild / verify --deep / relations / distill --candidates，
 *      CLI 级结果原样记录；
 *   4. 对八命名查询做「快档句柄 vs 全量真值」逐字载荷对照（真实口袋，不是合成夹具）；
 *   5. 数上下文字节：口袋全部 md vs 默认 pack 输出 vs --capsule 输出；
 *   6. 建一个临时 Yuan workspace 注册该口袋，跑 workspace query active-at，
 *      与 Quan 同名查询的 perPocket 载荷逐字对照。
 *
 * 不做什么：不跑模型任务，不测“任务成功率提升”，不把合成数据伪装成真实任务。
 * 这里的数字只证明真实语法/真实文件名的口袋上，3.9 机制能跑通且业务载荷一致。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const ISOLATED_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-real-bench-hub-'));
if (!process.env.CONTEXTPOCKET_HOME) process.env.CONTEXTPOCKET_HOME = ISOLATED_HOME;

const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const writer = require(path.join(ROOT, 'lib', 'writer'));
const bridge = require(path.join(ROOT, 'lib', 'graph-store-bridge'));
const graphQuery = require(path.join(ROOT, 'lib', 'graph-query'));
const graphPrimitives = require(path.join(ROOT, 'lib', 'graph-primitives'));

const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const YUAN_CLI = path.join(ROOT, 'lang', 'bin', 'context-pocket-yuan.js');

const ARGV = process.argv.slice(2);
const JSON_OUT = ARGV.includes('--json');
const KEEP = ARGV.includes('--keep');
const projectArg = ARGV.find((a) => !a.startsWith('--'));
if (!projectArg) {
  console.error('usage: node tests/profile-real-project.js <projectDir> [--json] [--keep]');
  process.exit(2);
}
const PROJECT_DIR = path.resolve(projectArg);

const PAYLOAD_FIELDS = ['nodes', 'edges', 'complete', 'truncated', 'reason', 'covered', 'omissions', 'path', 'pathEdges'];
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'ContextPocket', '.contextpocket', 'assets', 'coverage', '.cache', '__pycache__']);
const TEXT_EXT = new Set(['.md', '.txt', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc', '.html',
  '.css', '.scss', '.yml', '.yaml', '.toml', '.py', '.sh', '.bat', '.ps1', '.xml', '.csv', '.sql', '.go', '.rs', '.java', '.c', '.h', '.cpp']);
const MAX_FILE_BYTES = 512 * 1024;
const MAX_FILES = 200;
const MAX_DEPTH = 6;

// 脱敏规则：只替换形状明确的东西，宁少不滥；计数只报命中次数。
const REDACTIONS = [
  ['key-sk', /\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_KEY]'],
  ['key-github', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[REDACTED_KEY]'],
  ['key-github-pat', /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED_KEY]'],
  ['key-aws', /\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_KEY]'],
  ['bearer', /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/g, 'Bearer [REDACTED]'],
  ['secret-assign', /((?:api[_-]?key|secret|token|password|passwd)['"]?\s*[:=]\s*)(['"]?)[A-Za-z0-9_.\-]{12,}\2/gi, '$1$2[REDACTED]$2'],
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[EMAIL]'],
  ['win-user-path', /([A-Za-z]:\\Users\\)[^\\\s'"`]+/g, '$1<user>'],
  ['posix-user-path', /(\/(?:Users|home)\/)[^/\s'"`]+/g, '$1<user>'],
];

function redact(text, counts) {
  let out = text;
  for (const [name, re, replacement] of REDACTIONS) {
    out = out.replace(re, function () {
      counts[name] = (counts[name] || 0) + 1;
      return replacement.replace(/\$(\d)/g, (m, n) => arguments[Number(n) - 1] === undefined ? m : arguments[Number(n) - 1]);
    });
  }
  return out;
}

function copySanitized(srcRoot, dstRoot) {
  const counts = {};
  let files = 0;
  let bytes = 0;
  let skippedBig = 0;

  function walk(srcDir, rel, depth) {
    if (depth > MAX_DEPTH || files >= MAX_FILES) return;
    const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files >= MAX_FILES) return;
      const srcPath = path.join(srcDir, entry.name);
      const relPath = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        fs.mkdirSync(path.join(dstRoot, relPath), { recursive: true });
        walk(srcPath, relPath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!TEXT_EXT.has(ext)) continue;
      const stat = fs.statSync(srcPath);
      if (stat.size > MAX_FILE_BYTES) { skippedBig++; continue; }
      const raw = fs.readFileSync(srcPath, 'utf8');
      if (raw.indexOf('\u0000') !== -1) continue;
      const clean = redact(raw, counts);
      const target = path.join(dstRoot, relPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, clean, 'utf8');
      files++;
      bytes += Buffer.byteLength(clean, 'utf8');
    }
  }

  walk(srcRoot, '', 0);
  return { files, bytes, redactions: counts, skippedBig };
}

function runCli(cli, args, cwd) {
  try {
    const stdout = execFileSync(process.execPath, [cli, ...args], {
      cwd: cwd || ROOT,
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

function jsonLine(result, label) {
  const lines = String(result.stdout).split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1) {
    throw new Error((label || 'cli') + ' expected one JSON line, got ' + lines.length + ' (code ' + result.code + ')\n' + result.stdout + result.stderr);
  }
  return JSON.parse(lines[0]);
}

function payloadOf(result) {
  const out = {};
  for (const field of PAYLOAD_FIELDS) {
    if (result[field] !== undefined) out[field] = result[field];
  }
  return out;
}

function seedPocket(projectDir) {
  const made = bootstrap(projectDir);
  const pocketDir = made.pocketDir;

  // 真实日期工作记录：YYYY-MM-DD.md → 每条 `- ` 条目写成一轮。
  const entries = fs.readdirSync(projectDir).filter((name) => /^\d{4}-\d{2}-\d{2}\.md$/.test(name)).sort();
  let turns = 0;
  let date = null;
  for (const name of entries) {
    date = name.replace(/\.md$/, '');
    const lines = fs.readFileSync(path.join(projectDir, name), 'utf8').split(/\r?\n/);
    for (const line of lines) {
      if (!/^\s*[-*]\s+/.test(line)) continue;
      const bullet = line.replace(/^\s*[-*]\s+/, '').trim();
      if (!bullet) continue;
      writer.appendLogBlock(pocketDir, {
        gist: bullet.slice(0, 36),
        tags: ['修复'],
        user: ['用户原话：' + date + ' 工作记录第 ' + (turns + 1) + ' 条'],
        action: [bullet],
        when: date,
      });
      turns++;
    }
  }

  // README 里的真实约束写成硬约束（token-dashboard：“不访问外网，不上传数据，不需要额外账号”）。
  const readmePath = path.join(projectDir, 'README.md');
  if (fs.existsSync(readmePath)) {
    const readme = fs.readFileSync(readmePath, 'utf8');
    const constraintLine = readme.split(/\r?\n/).find((line) => line.indexOf('不访问外网') !== -1);
    if (constraintLine) {
      const absolutePath = path.join(pocketDir, 'absolute.md');
      const base = fs.readFileSync(absolutePath, 'utf8').replace(/\s+$/, '');
      fs.writeFileSync(absolutePath, base + '\n\n## 🔒 T1 · 本地只读\n> ' + constraintLine.replace(/^[-*]\s+/, '') + '\n', 'utf8');
    }
  }
  return { pocketDir, turns, date };
}

function main() {
  const startedAt = Date.now();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-real-bench-'));
  const sanitizedDir = path.join(workDir, 'project');
  fs.mkdirSync(sanitizedDir, { recursive: true });

  const copy = copySanitized(PROJECT_DIR, sanitizedDir);
  const pocketInfo = seedPocket(sanitizedDir);
  const pocketDir = pocketInfo.pocketDir;

  // ---- Quan CLI 门禁级检查 ----
  const rebuild = runCli(CLI, ['graph', 'rebuild', '--json', '--dir', sanitizedDir]);
  const rebuildJson = rebuild.code === 0 ? jsonLine(rebuild, 'graph rebuild') : { ok: false, code: rebuild.code, stderr: rebuild.stderr };
  const verify = runCli(CLI, ['graph', 'verify', '--deep', '--json', '--dir', sanitizedDir]);
  const verifyJson = verify.code === 0 ? jsonLine(verify, 'graph verify') : { ok: false, code: verify.code, stderr: verify.stderr };
  const relationsRun = runCli(CLI, ['graph', 'relations', '--json', '--dir', sanitizedDir]);
  const relationsJson = relationsRun.code === 0 ? jsonLine(relationsRun, 'graph relations') : { ok: false, code: relationsRun.code, stderr: relationsRun.stderr };
  const distillRun = runCli(CLI, ['distill', '--candidates', '--json', '--dir', sanitizedDir]);
  let distillJson = null;
  try { distillJson = distillRun.code === 0 ? jsonLine(distillRun, 'distill candidates') : null; } catch (e) { distillJson = null; }

  // ---- 快档 vs 全量真值：真实口袋上的八命名查询 ----
  const loaded = bridge.loadGraph(pocketDir);
  const graph = loaded.graph;
  const read = bridge.readStore(pocketDir);
  let handle = null;
  try {
    handle = bridge.loadRetrieval(pocketDir, {
      baseGraphRoot: read.manifest.graphRoot,
      baseStoreManifestHash: bridge.storeManifestHashOf(read.manifest),
      sourceSnapshotHash: require(path.join(ROOT, 'lib', 'memory-snapshot')).snapshotIdentity(pocketDir).memoryDigest,
      nodeCount: graph.nodes.length,
      edgeCount: graph.edges.length,
    });
  } catch (e) { handle = null; }

  const fileNode = graph.nodes.find((n) => n.type === 'File');
  const eventNode = graph.nodes.find((n) => n.type === 'Event');
  const claimNode = graph.nodes.find((n) => n.type === 'Claim');
  const asOf = pocketInfo.date ? graphPrimitives.toEpochDay(pocketInfo.date) : 20000;
  const probes = [];
  if (eventNode) {
    probes.push(['deps-of', { node: eventNode.id }]);
    probes.push(['evidence-for', { node: eventNode.id }]);
    probes.push(['tests-for-claim', { node: eventNode.id }]);
  }
  if (fileNode) probes.push(['claims-by-file', { path: fileNode.id.replace(/^file:/, '') }]);
  probes.push(['active-at', { asOf: asOf }]);
  probes.push(['conflicts', {}]);
  probes.push(['orphans', {}]);
  if (fileNode && eventNode && fileNode.id !== eventNode.id) {
    probes.push(['path', { from: fileNode.id, to: eventNode.id }]);
  }

  const queryRows = [];
  for (const [name, args] of probes) {
    let fast = null;
    let full = null;
    try {
      fast = graphQuery.runNamedQuery(graph, name, args, {}, handle);
      full = graphQuery.runNamedQuery(graph, name, args, {}, null);
    } catch (e) {
      queryRows.push({ name: name, error: (e && e.code) || String(e), parity: 'N/A' });
      continue;
    }
    queryRows.push({
      name: name,
      fastMode: fast.plan.mode,
      parity: JSON.stringify(payloadOf(fast)) === JSON.stringify(payloadOf(full)) ? 'OK' : 'DIFF',
      returned: fast.stats.returned,
      scannedFast: fast.stats.scannedNodes,
      scannedFull: full.stats.scannedNodes,
      retrievalBytes: fast.stats.retrievalBytes,
    });
  }
  const parityOk = queryRows.filter((row) => row.parity === 'OK').length;
  const parityDiff = queryRows.filter((row) => row.parity === 'DIFF').length;

  // ---- 上下文字节：口袋全部 md vs 默认 pack 输出 vs capsule 输出 ----
  let pocketMdBytes = 0;
  for (const name of fs.readdirSync(pocketDir)) {
    if (/\.md$/.test(name)) pocketMdBytes += fs.statSync(path.join(pocketDir, name)).size;
  }
  const task = 'openDashboard Windows 分支 URL 截断 修复';
  const packRun = runCli(CLI, ['pack', task, '--dir', sanitizedDir]);
  const capsuleRun = runCli(CLI, ['pack', task, '--capsule', '--json', '--dir', sanitizedDir]);
  let capsuleJson = null;
  try { capsuleJson = jsonLine(capsuleRun, 'pack --capsule'); } catch (e) { capsuleJson = null; }

  // ---- Yuan workspace：注册同一口袋，跑同名查询，与 Quan 逐字对照 ----
  // 口袋必须位于 workspace 根目录内（workspace 的硬约束），所以根目录就用 workDir。
  const wsDir = workDir;
  const wsInit = runCli(YUAN_CLI, ['workspace', 'init', '--name', 'real-bench', '--dir', wsDir]);
  const wsAdd = runCli(YUAN_CLI, ['workspace', 'add', 'real', sanitizedDir, '--dir', wsDir]);
  const wsArgs = ['workspace', 'query', 'deps-of', 'real:' + (eventNode ? eventNode.id : 'event:T1'), '--dir', wsDir, '--json'];
  const wsQuery = runCli(YUAN_CLI, wsArgs);
  let wsJson = null;
  try { wsJson = wsQuery.code === 0 ? jsonLine(wsQuery, 'workspace query') : null; } catch (e) { wsJson = null; }
  let yuanParity = 'N/A';
  let yuanReturned = null;
  if (wsJson && eventNode) {
    const quanDeps = graphQuery.runNamedQuery(graph, 'deps-of', { node: eventNode.id }, {}, null);
    const row = (wsJson.perPocket || []).find((entry) => entry.pocket === 'real');
    if (row) {
      yuanReturned = row.stats ? row.stats.returned : (Array.isArray(row.nodes) ? row.nodes.length : null);
      let same = true;
      for (const field of PAYLOAD_FIELDS) {
        if (JSON.stringify(row[field]) !== JSON.stringify(quanDeps[field])) same = false;
      }
      yuanParity = same ? 'OK' : 'DIFF';
    }
  }

  const report = {
    project: path.basename(PROJECT_DIR),
    node: process.version,
    platform: process.platform + ' ' + process.arch,
    cpu: (os.cpus()[0] && os.cpus()[0].model) || 'unknown',
    copy: copy,
    pocket: {
      turns: pocketInfo.turns,
      date: pocketInfo.date,
      nodes: graph.nodes.length,
      edges: graph.edges.length,
      files: graph.nodes.filter((n) => n.type === 'File').length,
    },
    cli: {
      rebuildOk: rebuildJson && rebuildJson.ok === true,
      verifyDeepOk: verifyJson && verifyJson.ok === true,
      relationsCount: relationsJson && Array.isArray(relationsJson.relations) ? relationsJson.relations.length : (relationsJson && relationsJson.counts ? relationsJson.counts : null),
      distillCandidates: distillJson && (Array.isArray(distillJson.candidates) ? distillJson.candidates.length : (distillJson.count !== undefined ? distillJson.count : null)),
    },
    queries: queryRows,
    queryParity: { ok: parityOk, diff: parityDiff },
    contextBytes: {
      pocketMdBytes: pocketMdBytes,
      packBytes: Buffer.byteLength(packRun.stdout, 'utf8'),
      capsuleBytes: capsuleJson ? Buffer.byteLength(capsuleRun.stdout.trim(), 'utf8') : null,
      capsuleComplete: capsuleJson ? capsuleJson.complete : null,
      capsuleOmissions: capsuleJson && Array.isArray(capsuleJson.omissions) ? capsuleJson.omissions.length : null,
    },
    yuan: {
      initOk: wsInit.code === 0,
      addOk: wsAdd.code === 0,
      queryOk: wsQuery.code === 0 && !!wsJson,
      query: 'deps-of real:' + (eventNode ? eventNode.id : 'event:T1'),
      returned: yuanReturned,
      perPocketParity: yuanParity,
    },
    elapsedMs: Date.now() - startedAt,
    workDir: KEEP ? workDir : null,
  };

  console.log('RealProjectBench · ' + report.project + ' · node ' + report.node + ' · ' + report.cpu);
  console.log('');
  console.log('脱敏副本: ' + copy.files + ' 文件 / ' + copy.bytes + ' B；脱敏命中 '
    + Object.keys(copy.redactions).map((k) => k + '=' + copy.redactions[k]).join(', ') + '；跳过超大文件 ' + copy.skippedBig);
  console.log('真实口袋: ' + pocketInfo.turns + ' 轮（2026-12-02 工作记录）/ ' + graph.nodes.length + ' 节点 / ' + graph.edges.length + ' 边 / ' + report.pocket.files + ' File 节点');
  console.log('');
  console.log('| CLI 检查 | 结果 |');
  console.log('|---|---|');
  console.log('| graph rebuild | ' + (report.cli.rebuildOk ? 'ok' : 'FAIL ' + JSON.stringify(rebuildJson).slice(0, 200)) + ' |');
  console.log('| graph verify --deep | ' + (report.cli.verifyDeepOk ? 'ok' : 'FAIL ' + JSON.stringify(verifyJson).slice(0, 200)) + ' |');
  console.log('| graph relations | ' + JSON.stringify(report.cli.relationsCount) + ' |');
  console.log('| distill --candidates | ' + JSON.stringify(report.cli.distillCandidates) + ' |');
  console.log('');
  console.log('| query | fast mode | parity | returned | scanned fast/full | retrievalBytes |');
  console.log('|---|---|---|---|---|---|');
  for (const row of queryRows) {
    if (row.error) { console.log('| ' + row.name + ' | ERROR ' + row.error + ' | N/A | - | - | - |'); continue; }
    console.log('| ' + row.name + ' | ' + row.fastMode + ' | ' + row.parity + ' | ' + row.returned
      + ' | ' + row.scannedFast + '/' + row.scannedFull + ' | ' + row.retrievalBytes + ' |');
  }
  console.log('');
  console.log('| 上下文字节 | 口袋 md | 默认 pack | capsule | capsule complete | omissions |');
  console.log('|---|---|---|---|---|---|');
  console.log('| ' + task + ' | ' + pocketMdBytes + ' | ' + report.contextBytes.packBytes + ' | ' + report.contextBytes.capsuleBytes
    + ' | ' + report.contextBytes.capsuleComplete + ' | ' + report.contextBytes.capsuleOmissions + ' |');
  console.log('');
  console.log('Yuan workspace: init=' + report.yuan.initOk + ' add=' + report.yuan.addOk + ' query=' + report.yuan.queryOk
    + ' · ' + report.yuan.query + ' · returned=' + report.yuan.returned
    + ' · perPocket vs Quan=' + report.yuan.perPocketParity
    + ' · 耗时 ' + report.elapsedMs + ' ms'
    + (wsInit.code !== 0 ? ' · init stderr: ' + wsInit.stderr.slice(0, 200) : '')
    + (wsAdd.code !== 0 ? ' · add stderr: ' + wsAdd.stderr.slice(0, 200) : '')
    + (wsQuery.code !== 0 ? ' · query stderr: ' + wsQuery.stderr.slice(0, 200) : ''));

  if (JSON_OUT) {
    console.log('');
    console.log(JSON.stringify(report, null, 2));
  }
  if (KEEP) {
    console.log('');
    console.log('kept: ' + workDir);
  } else {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (e) { /* 临时目录交给 OS 回收 */ }
  }
}

try {
  main();
} finally {
  try { fs.rmSync(ISOLATED_HOME, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}