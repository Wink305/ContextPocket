'use strict';

/**
 * 检索夹具生成器（一次性工具 + 测试可 require）。
 *
 * 用法：
 *   node tests/fixtures/retrieval/generate.js              重写 manifest.json（100 / 1k / 10k + 边界口袋）
 *   node tests/fixtures/retrieval/generate.js --large      额外把 100k 节点 / 1M 边算进 manifest（慢，约一分钟）
 *   node tests/fixtures/retrieval/generate.js --write 1000 --out <dir>   落盘一份，供人工排查
 *
 * 为什么夹具是「生成」而不是「提交」：
 *   1. 100k 节点 / 1M 边的 JSONL 上百 MB，进 git 会把仓库撑爆，也违背零依赖的定位；
 *   2. 边界夹具里必须有 CRLF / BOM / 非法 UTF-8 截断这些**故意违规的字节**，
 *      而仓库的 `.gitattributes` 要求 `* text=auto eol=lf`（`npm run verify-eol` 会拦）。
 *      这些字节只能运行时造，不能进版本库。
 *
 * 所以进库的只有本文件与 `manifest.json`（计数 + 字节数 + sha256）。可复跑性靠摘要锁：
 * 同 seed 同参数必须得到同一份字节，`tests/retrieval-fixtures.js` 每次重算并比对。
 *
 * 规模口径：边数固定为节点数的 10 倍（100k → 1M），这样跨规模比较时密度不变，
 * 「retrievalBytes 是否随无关图规模线性增长」才有意义。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SEED = 20261212;
const SCHEMA = 'retrieval-fixtures/v1';
const EDGE_RATIO = 10;
const DEFAULT_SCALES = [100, 1000, 10000];
const LARGE_SCALE = 100000;

/** mulberry32：32 位状态、无依赖、跨平台逐位一致。 */
function makeRandom(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EVENT_WORDS = ['接入', '回滚', '缓存', '口径', 'retry', 'index', '并发', '迁移', '预算', 'trace'];
const MODULES = ['api', 'web', 'core', 'store', 'cli', 'graph', 'query', 'sync'];
const EDGE_TYPES = ['affects', 'supports', 'corrects', 'tagged', 'derived-from', 'x-ref'];
const BASES = ['explicit', 'structural', 'lexical', 'semantic'];
const NODE_MIX = [
  ['Event', 60],
  ['File', 20],
  ['Claim', 10],
  ['Evidence', 5],
  ['ADR', 2],
  ['Rule', 1],
  ['tag', 1],
  ['pref', 1],
];

function pickType(random) {
  const roll = random() * 100;
  let acc = 0;
  for (const [type, weight] of NODE_MIX) {
    acc += weight;
    if (roll < acc) return type;
  }
  return 'Event';
}

/**
 * 生成一张确定的图。节点 id 与边的顺序只由 seed 与 nodeCount 决定，
 * 不读系统时间、不依赖 locale、不用 Math.random。
 */
function buildGraph(nodeCount, seed) {
  const random = makeRandom(seed === undefined ? SEED : seed);
  const nodes = [];
  const byType = { Event: [], File: [], Claim: [], Evidence: [] };

  for (let i = 0; i < nodeCount; i++) {
    const type = pickType(random);
    let id;
    if (type === 'File') {
      id = 'file:src/' + MODULES[i % MODULES.length] + '/mod-' + Math.floor(i / MODULES.length) + '.js';
    } else if (type === 'Claim') {
      id = 'claim:' + crypto.createHash('sha256').update('claim-' + i).digest('hex').slice(0, 16);
    } else {
      id = type.toLowerCase() + ':T' + (i + 1);
    }
    const word = EVENT_WORDS[i % EVENT_WORDS.length];
    nodes.push({
      id,
      type,
      label: word + ' #' + i + (i % 7 === 0 ? ' ' + 'x'.repeat(200) : ''),
      recordedAt: 20000 + (i % 365),
      source: 'log.md',
    });
    if (byType[type]) byType[type].push(id);
  }

  // 边必须引用存在的节点：从四类主节点里取，避免生成悬空边污染 M2 的对照。
  const pool = byType.Event.concat(byType.File, byType.Claim, byType.Evidence);
  const edgeCount = nodeCount * EDGE_RATIO;
  const edges = [];
  for (let i = 0; i < edgeCount; i++) {
    const from = pool[Math.floor(random() * pool.length)];
    const to = pool[Math.floor(random() * pool.length)];
    edges.push({
      from,
      to: from === to ? pool[(pool.indexOf(to) + 1) % pool.length] : to,
      type: EDGE_TYPES[i % EDGE_TYPES.length],
      basis: BASES[(i + 1) % BASES.length],
    });
  }
  return { nodes, edges };
}

/** 纯摘要：与 writeGraphJsonl 逐字节同一份内容，但不落盘。测试用它省 IO。 */
function digestGraph(graph) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  const feed = (line) => {
    const buffer = Buffer.from(line + '\n', 'utf8');
    hash.update(buffer);
    bytes += buffer.length;
  };
  for (const node of graph.nodes) feed(JSON.stringify({ kind: 'node', value: node }));
  for (const edge of graph.edges) feed(JSON.stringify({ kind: 'edge', value: edge }));
  return { bytes, sha256: 'sha256:' + hash.digest('hex') };
}

/** 逐行写 JSONL 并增量算摘要，避免把 100k / 1M 全量字符串拼在内存里。 */
function writeGraphJsonl(dir, graph) {
  const hash = crypto.createHash('sha256');
  const target = path.join(dir, 'graph.jsonl');
  const stream = fs.createWriteStream(target);
  let bytes = 0;
  const write = (line) => {
    const buffer = Buffer.from(line + '\n', 'utf8');
    hash.update(buffer);
    bytes += buffer.length;
    stream.write(buffer);
  };
  for (const node of graph.nodes) write(JSON.stringify({ kind: 'node', value: node }));
  for (const edge of graph.edges) write(JSON.stringify({ kind: 'edge', value: edge }));
  return new Promise((resolve, reject) => {
    stream.end(() => resolve({ target, bytes, sha256: 'sha256:' + hash.digest('hex') }));
    stream.on('error', reject);
  });
}

/**
 * 边界口袋夹具：M1 快路径必须逐条对上的输入。
 * 这些内容故意违反仓库自身的行尾 / 编码规则，所以只存在于临时目录。
 */
function buildBoundaryCases() {
  const block = (n, extra) => [
    '## T' + n + ' · 边界用例',
    '> User: 造一条 T' + n + ' 的边界记录',
    '> Action: 写 log.md 的第 ' + n + ' 块',
    '> Summary: ' + (extra || '正常内容'),
    '',
  ].join('\n');

  const cases = [];

  cases.push({
    name: 'empty-log',
    files: { 'log.md': '' },
    note: '空文件：快路径必须直接判定为空，不读第二遍',
  });

  cases.push({
    name: 'single-block',
    files: { 'log.md': '## SESSION 2026-11-15\n\n' + block(1) },
    note: '单块：尾部检查的退化边界',
  });

  cases.push({
    name: 'cross-day',
    files: {
      'log.md': '## SESSION 2026-11-15\n\n' + block(1) + '\n## SESSION 2026-11-16\n\n' + block(2),
    },
    note: '跨日：SESSION 头决定日期，不靠 mtime',
  });

  cases.push({
    name: 'duplicate-numbering',
    files: {
      'log.md': '## SESSION 2026-11-15\n\n' + block(1) + '\n' + block(1) + '\n' + block(3),
    },
    note: '重复编号：解析必须如实报告，不能自动改号',
  });

  cases.push({
    name: 'fix-block',
    files: {
      'log.md': '## SESSION 2026-11-15\n\n' + block(2) + '\n## T2-fix · 更正\n> User: 更正 T2\n> Action: 改 Summary\n\n',
    },
    note: 'fix 块：不是新轮次，不参与 T 计数',
  });

  cases.push({
    name: 'crlf',
    files: { 'log.md': '## SESSION 2026-11-15\r\n\r\n' + block(1).replace(/\n/g, '\r\n') },
    note: 'CRLF：仓库要求 LF，但读取必须容忍',
  });

  cases.push({
    name: 'bom',
    files: { 'log.md': '\ufeff## SESSION 2026-11-15\n\n' + block(1) },
    note: 'BOM：首块解析不能把 BOM 当标题字符',
  });

  cases.push({
    name: 'large-field',
    files: { 'log.md': '## SESSION 2026-11-15\n\n' + block(1, 'y'.repeat(200000)) },
    note: '大字段：单行 200k，快路径不能整文件读进内存',
  });

  cases.push({
    name: 'truncated-utf8',
    // 0xe4 0xb8 是「中」的前两字节，故意截断
    files: { 'log.md': Buffer.concat([
      Buffer.from('## SESSION 2026-11-15\n\n' + block(1), 'utf8'),
      Buffer.from([0xe4, 0xb8]),
    ]) },
    note: '非法 UTF-8 截断：必须报错或替换，不能静默丢字节',
  });

  cases.push({
    name: 'archived',
    files: {
      'log.md': '## SESSION 2026-11-15\n\n' + block(1),
      'archive/2026-10.md': '## SESSION 2026-10-01\n\n' + block(9, '归档块'),
    },
    note: '归档：T 编号跨文件唯一，快路径不能只看 log.md',
  });

  return cases;
}

function digestCases(cases) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  for (const item of cases) {
    hash.update('case:' + item.name + '\n');
    for (const name of Object.keys(item.files).sort()) {
      const buffer = Buffer.isBuffer(item.files[name]) ? item.files[name] : Buffer.from(item.files[name], 'utf8');
      hash.update('file:' + name + ':' + buffer.length + '\n');
      hash.update(buffer);
      bytes += buffer.length;
    }
  }
  return { bytes, sha256: 'sha256:' + hash.digest('hex') };
}

function materialize(cases, dir) {
  for (const item of cases) {
    const caseDir = path.join(dir, item.name);
    for (const name of Object.keys(item.files)) {
      const target = path.join(caseDir, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const buffer = Buffer.isBuffer(item.files[name]) ? item.files[name] : Buffer.from(item.files[name], 'utf8');
      fs.writeFileSync(target, buffer);
    }
  }
  return dir;
}

async function describeScale(nodeCount) {
  const graph = buildGraph(nodeCount, SEED);
  const scratch = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cp-fixture-'));
  const started = Date.now();
  const result = await writeGraphJsonl(scratch, graph);
  const elapsedMs = Date.now() - started;
  fs.rmSync(scratch, { recursive: true, force: true });
  return {
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    bytes: result.bytes,
    sha256: result.sha256,
    generateMs: elapsedMs,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const wantLarge = argv.includes('--large');
  const writeIndex = argv.indexOf('--write');
  const outIndex = argv.indexOf('--out');

  if (writeIndex !== -1) {
    const nodeCount = Number(argv[writeIndex + 1]);
    const out = outIndex !== -1 ? argv[outIndex + 1] : path.join(require('os').tmpdir(), 'cp-retrieval-fixture');
    fs.mkdirSync(out, { recursive: true });
    const graph = buildGraph(nodeCount, SEED);
    const result = await writeGraphJsonl(out, graph);
    console.log('wrote ' + result.target + ' (' + graph.nodes.length + ' nodes / ' + graph.edges.length + ' edges, ' + result.bytes + ' bytes)');
    console.log('  ' + result.sha256);
    return;
  }

  const manifest = {
    schema: SCHEMA,
    seed: SEED,
    edgeRatio: EDGE_RATIO,
    note: '夹具不入库：100k / 1M 的 JSONL 上百 MB，且边界夹具必须含 CRLF / BOM / 非法 UTF-8，'
      + '与 `.gitattributes` 的 LF 契约冲突。可复跑性由 sha256 锁：同 seed 同规模必须得到同一份字节。',
    scales: [],
    boundary: { cases: [], bytes: 0, sha256: '' },
  };

  const scales = DEFAULT_SCALES.slice();
  if (wantLarge) scales.push(LARGE_SCALE);
  for (const scale of scales) {
    const entry = await describeScale(scale);
    manifest.scales.push(Object.assign({ nodeCount: scale }, entry));
    console.log('  scale ' + scale + ': ' + entry.nodes + ' nodes / ' + entry.edges + ' edges / '
      + entry.bytes + ' bytes / ' + entry.generateMs + ' ms');
  }

  const cases = buildBoundaryCases();
  const digest = digestCases(cases);
  manifest.boundary = {
    cases: cases.map((item) => ({ name: item.name, files: Object.keys(item.files).sort(), note: item.note })),
    bytes: digest.bytes,
    sha256: digest.sha256,
  };

  const target = path.join(__dirname, 'manifest.json');
  fs.writeFileSync(target, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log('wrote ' + target);
  console.log('  boundary: ' + cases.length + ' cases / ' + digest.bytes + ' bytes');
}

module.exports = {
  SEED,
  SCHEMA,
  EDGE_RATIO,
  DEFAULT_SCALES,
  LARGE_SCALE,
  makeRandom,
  buildGraph,
  digestGraph,
  writeGraphJsonl,
  buildBoundaryCases,
  digestCases,
  materialize,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error && error.stack ? error.stack : String(error));
    process.exit(1);
  });
}
