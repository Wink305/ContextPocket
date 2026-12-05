'use strict';

/**
 * ContextPocket — 统一证据快照（3.6）
 *
 * 解决的问题：3.5 里 pack / review / quality / preflight 各查一次 Git、各解析
 * 一次 Markdown，于是同一个请求内部可能看到三种"当前状态"，回执无法回答
 * "这份上下文验证的是哪一版记忆"。
 *
 * 这里只做三件事：
 *   1. 一次采集 Git 工作树（复用 working-tree 的采集入口）；
 *   2. 给 living Markdown 源文件算规范化 SHA-256；
 *   3. 只编译一次 Memory IR、只派生一次既有 links 图，并把两者挂在快照上。
 *
 * 边界：
 *   - 快照不是新的事实源，只是"本次计算的身份与边界"；删掉它不丢任何内容。
 *   - 快照只读：不刷新搜索索引、不写图缓存。契约模式必须能在零写入下工作。
 *   - 哈希只证明完整性与漂移，不证明记忆内容客观为真。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getProjectRoot } = require('./core');
const { inspectWorkingTree, hashFileList } = require('./working-tree');
const { deriveLinks } = require('./links-core');
const { compileMemoryIR } = require('./memory-ir');

const SNAPSHOT_SCHEMA = 'memory-snapshot/v1';

/**
 * 本次计算使用的投影版本。快照把版本写进回执，是为了让"同一份快照"这句话
 * 可验证：投影规则一改，旧快照的结论就不该被当作同一份结论。
 */
const PROJECTION = {
  ir: 'memory-ir/2',
  graph: 'node-graph/v3',
  contract: 'context-contract/v1',
  temporal: 'temporal/v1',
  kernel: 'projection-kernel/v1',
};

/**
 * 规范化文本：去掉 BOM、统一换行。
 *
 * 只做这两件事，不做 trim —— 行尾空白、末尾换行都是内容的一部分，
 * 替用户"顺手修掉"会让真实改动在哈希里消失。
 */
function normalizeText(text) {
  return String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * 稳定 JSON：键名递归排序、无空白。
 *
 * 回执要"字节稳定"，就不能依赖对象字面量的书写顺序 —— 同一份数据在两次
 * 请求里可能由不同的构造顺序产生，序列化结果必须只由内容决定。
 */
function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return 'null';
}

/** 只保留 Pocket 根目录下的 Markdown —— 它们才是内容真值，子目录不属于数据契约。 */
function listSourceFiles(pocketDir) {
  let entries;
  try {
    entries = fs.readdirSync(pocketDir, { withFileTypes: true });
  } catch (e) {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

/**
 * 给每个 living Markdown 源文件算规范化哈希。
 * 读不到的文件直接跳过：快照描述"存在的证据"，不替缺失文件编一个哈希。
 */
function hashSources(pocketDir) {
  const sources = [];
  for (const name of listSourceFiles(pocketDir)) {
    let text;
    try {
      text = fs.readFileSync(path.join(pocketDir, name), 'utf-8');
    } catch (e) {
      continue;
    }
    const normalized = normalizeText(text);
    sources.push({
      path: name,
      sha256: sha256(normalized),
      bytes: Buffer.byteLength(normalized, 'utf8'),
    });
  }
  return sources;
}

/**
 * memoryDigest：所有源文件 (路径, 哈希) 的联合摘要。
 * 任意一个字节变化都会改变它 —— 这是"记忆漂移"的唯一判据。
 */
function digestSources(sources) {
  const lines = sources
    .map((source) => source.path + '\u0000' + source.sha256)
    .sort();
  return sha256(lines.join('\n'));
}

/**
 * 从既有 links 图里取每个 T-block 的标签。
 *
 * 为什么不重新 parseLogAll：快照的价值就是"一次解析"。标签在派生图里已经是
 * `T<n> --tagged--> tag:<name>` 的边，直接读边即可，无需第二次解析 log.md。
 */
function collectEventTags(legacyGraph) {
  const tags = {};
  for (const edge of legacyGraph.edges || []) {
    if (edge.type !== 'tagged' || !/^T\d+$/.test(edge.from)) continue;
    if (!/^tag:/.test(edge.to)) continue;
    const tag = edge.to.slice(4);
    if (!tags[edge.from]) tags[edge.from] = [];
    if (!tags[edge.from].includes(tag)) tags[edge.from].push(tag);
  }
  for (const id of Object.keys(tags)) tags[id].sort();
  return tags;
}

/**
 * 建立一份证据快照。
 *
 * @param {string} pocketDir ContextPocket 目录
 * @param {object} [options]
 * @param {string} [options.projectDir] 项目根目录（默认 pocket 的父目录）
 * @param {object} [options.workingTree] 已采集的 Git 状态（复用调用方的采集结果）
 * @param {boolean} [options.withNodeGraph=true] 是否顺带派生 Node Graph v1
 * @returns {object} 快照
 */
function createSnapshot(pocketDir, options = {}) {
  const projectDir = options.projectDir || getProjectRoot(pocketDir);
  const workingTree = options.workingTree || inspectWorkingTree(projectDir);
  const sources = hashSources(pocketDir);
  const memoryDigest = digestSources(sources);
  const changedFiles = (workingTree.files || []).slice().sort();

  const git = {
    status: workingTree.status || 'not_git_repository',
    head: workingTree.head === undefined ? null : workingTree.head,
    branch: workingTree.branch === undefined ? null : workingTree.branch,
    dirty: !!workingTree.dirty,
    changedFiles,
    changedFilesHash: workingTree.changedFilesHash || hashFileList(changedFiles),
    diffStat: workingTree.diffStat === undefined ? null : workingTree.diffStat,
  };

  // snapshotId 只覆盖"身份"：投影版本 + Git 提交身份 + 变更摘要 + 记忆摘要。
  // 不覆盖分支名与 diffStat —— 它们可读性信息，不是身份（同一次提交在不同
  // 检出里叫不同分支名，不该让回执互不兼容）。
  const snapshotId = sha256(canonicalJson({
    projection: PROJECTION,
    git: { head: git.head, changedFilesHash: git.changedFilesHash },
    memoryDigest,
  }));

  // 既有图只派生一次，并注入 IR：IR 内部的 deriveLinks 不再跑第二遍。
  const legacyGraph = options.legacyGraph || deriveLinks(pocketDir);
  const ir = options.ir || compileMemoryIR(pocketDir, { graph: legacyGraph });

  const snapshot = {
    schema: SNAPSHOT_SCHEMA,
    snapshotId,
    projection: Object.assign({}, PROJECTION),
    projectDir,
    pocketDir,
    git,
    sources,
    memoryDigest,
    eventTags: collectEventTags(legacyGraph),
    stats: {
      sources: sources.length,
      changedFiles: changedFiles.length,
      assertions: ir.stats.assertions,
      relations: ir.stats.relations,
      graphNodes: legacyGraph.nodes.length,
    },
    // 内部句柄：供 pack / review / contract 复用，避免重复解析。
    // 不参与序列化（canonicalJson 只序列化显式字段）。
    ir,
    legacyGraph,
  };

  if (options.withNodeGraph !== false) {
    // 延迟 require：node-graph 依赖 memory-snapshot 的哈希与规范 JSON，
    // 顶层互相 require 在 Node 14 下会拿到半初始化的 exports。
    const { buildNodeGraph } = require('./node-graph');
    snapshot.nodeGraph = buildNodeGraph(pocketDir, { snapshot });
  }

  return snapshot;
}

/**
 * 只算身份、不编译 IR 的轻量快照。
 *
 * `contract verify` 要在"当前仓库"上重新计算一次身份来比对旧回执，
 * 这一步不需要 IR 与图；给校验路径一条便宜的通道。
 */
function snapshotIdentity(pocketDir, options = {}) {
  const projectDir = options.projectDir || getProjectRoot(pocketDir);
  const workingTree = options.workingTree || inspectWorkingTree(projectDir);
  const sources = hashSources(pocketDir);
  const memoryDigest = digestSources(sources);
  const changedFiles = (workingTree.files || []).slice().sort();
  const git = {
    status: workingTree.status || 'not_git_repository',
    head: workingTree.head === undefined ? null : workingTree.head,
    branch: workingTree.branch === undefined ? null : workingTree.branch,
    dirty: !!workingTree.dirty,
    changedFiles,
    changedFilesHash: workingTree.changedFilesHash || hashFileList(changedFiles),
    diffStat: workingTree.diffStat === undefined ? null : workingTree.diffStat,
  };
  return {
    snapshotId: sha256(canonicalJson({
      projection: PROJECTION,
      git: { head: git.head, changedFilesHash: git.changedFilesHash },
      memoryDigest,
    })),
    projection: Object.assign({}, PROJECTION),
    projectDir,
    pocketDir,
    git,
    sources,
    memoryDigest,
  };
}

/** 单个文件当前哈希（用于回执作用域比对）。 */
function fileHash(pocketDir, relPath) {
  try {
    const text = fs.readFileSync(path.join(pocketDir, relPath), 'utf-8');
    return sha256(normalizeText(text));
  } catch (e) {
    return null;
  }
}

module.exports = {
  SNAPSHOT_SCHEMA,
  PROJECTION,
  createSnapshot,
  snapshotIdentity,
  hashSources,
  digestSources,
  fileHash,
  canonicalJson,
  normalizeText,
  sha256,
};
