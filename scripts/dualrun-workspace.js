'use strict';

/**
 * ContextPocket 3.8 · Yuan 工作区图 · 双路对照（node-graph/v4 口径）
 *
 * 收编前这个脚本比的是「legacy 工作区图 vs 每口袋 v4 图」，用来决定能不能切。
 * 收编后工作区图**就是** v4 投影，那个比较已经没有对象了 —— 于是它改成比
 * 「工作区图 vs 每口袋独立投影」：同一份事实的两条独立装配路径，任何一边多出、
 * 少掉或改类型都会被抓到。
 *
 * 为什么还值得留着：工作区层现在多了注记层（tag / pref / K / x-ref / 派生边）。
 * 没有这条锁，「工作区图悄悄自己又派生了一套词汇」或者「注记节点漏进规范层」
 * 都不会报错，只会让 graphRoot 覆盖到不该覆盖的东西。
 *
 * 边界：
 *   - 只写 `os.tmpdir()`，不碰仓库、不碰任何真实口袋；
 *   - 不改 `shared/manifest.json`，不新增 MCP 工具名；
 *   - 报告是**测量**，不是结论。
 *
 * 用法：
 *   node scripts/dualrun-workspace.js            # 人读报告，永远退 0
 *   node scripts/dualrun-workspace.js --json     # 机器读
 *   node scripts/dualrun-workspace.js --strict   # 有待查项就退 1（收编门禁用）
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const wg = require(path.join(ROOT, 'lang', 'lib', 'workspace-graph'));
const { createSnapshot } = require(path.join(ROOT, 'lang', 'lib', 'memory-snapshot'));
const prim = require(path.join(ROOT, 'lang', 'lib', 'graph-primitives'));
const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const writer = require(path.join(ROOT, 'lib', 'writer'));
const { readManifest, resolvePocket } = require(path.join(ROOT, 'lang', 'lib', 'workspace'));

const YUAN_CLI = path.join(ROOT, 'lang', 'bin', 'context-pocket-yuan.js');
const JSON_OUT = process.argv.includes('--json');
const STRICT = process.argv.includes('--strict');
const KEEP = process.argv.includes('--keep');

/** 规范层：进规范字节、参与 graphRoot。 */
const CANONICAL_NODE_TYPES = ['Event', 'Claim', 'Evidence', 'File'];
/** 注记层：检索与聚合结构，不投影。 */
const ANNOTATION_NODE_TYPES = ['tag', 'pref', 'K'];
const ANNOTATION_EDGE_TYPES = ['tagged', 'updated-in', 'x-ref',
  'derived-from', 'covers', 'contradicts', 'duplicate-of',
  'duplicate-adr', 'duplicate-req', 'duplicate-pref', 'shared-file',
  'same-tag', 'temporal-near'];

function runYuan(args, cwd) {
  const result = spawnSync(process.execPath, [YUAN_CLI].concat(args), {
    cwd, env: process.env, encoding: 'utf8', timeout: 60000,
  });
  if (result.status !== 0) {
    throw new Error('yuan ' + args.join(' ') + ' failed: ' + (result.stderr || result.stdout));
  }
  const line = String(result.stdout || '').trim().split('\n').filter(Boolean).pop();
  return line ? JSON.parse(line) : null;
}

function addTurn(pocketDir, gist, extra) {
  return writer.appendLogBlock(pocketDir, Object.assign({
    gist,
    user: ['用户要求'],
    action: ['修改 src/' + gist.replace(/\s+/g, '-') + '.js — 完成'],
    conflictCheck: false,
  }, extra || {}));
}

/**
 * 夹具：两个口袋，覆盖「有 tag、有 WHEN、有跨口袋引用、有 ADR / 需求 / 偏好」，
 * 外加一条工作区知识笔记与一条 `T<n>-fix` 更正块 —— 后者是 12-07 那次双跑
 * 完全没造过的类型，也是 `SCHEMA_NODE_TYPES` 里唯一没有夹具的 legacy 类型。
 */
function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-dualrun-'));
  const pockets = {};
  for (const name of ['api', 'web']) {
    const projectDir = path.join(root, name);
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'app.js'), '// fixture\n', 'utf8');
    const boot = bootstrap(projectDir, {});
    pockets[name] = { projectDir, pocketDir: boot.pocketDir };
  }

  addTurn(pockets.api.pocketDir, 'api 接口骨架', {
    when: '2026-11-01', tags: ['arch'], action: ['新增 src/api.js — 骨架'],
  });
  addTurn(pockets.api.pocketDir, 'api 调用 web', {
    when: '2026-11-02', tags: ['arch'], action: ['修改 src/api.js — depends on web:T1'],
  });
  addTurn(pockets.web.pocketDir, 'web 端点', {
    when: '2026-11-01', tags: ['arch'], action: ['新增 src/web.js — 端点'],
  });
  // 同一文件在两个口袋里都被改过：这组 `shared-file` 派生边只能靠 file 节点保住。
  addTurn(pockets.web.pocketDir, 'web 补测', {
    when: '2026-11-03', tags: ['test'], action: ['修改 src/web.js — 补测', '修改 src/api.js — 复用'],
  });
  // 更正块：`T<n>-fix` 不是 T-block，legacy 里是 correction 节点，v4 里是 Event。
  // 这是 `SCHEMA_NODE_TYPES` 里唯一长期没有夹具的 legacy 类型，直接按 SKILL.md
  // 的标题格式写进 log.md（writer 没有对应的追加函数）。
  fs.appendFileSync(path.join(pockets.web.pocketDir, 'log.md'), [
    '',
    '## T1-fix · web 端点补正 · [correction]',
    '',
    '### Action',
    '- 修改 src/web.js — 端点补正',
    '',
  ].join('\n'), 'utf8');

  // 跨口袋同标题 ADR / 同文本需求：`duplicate-adr` 与 `duplicate-req` 两组的夹具。
  writer.addDecision(pockets.api.pocketDir, { title: '用倒排索引', decision: '倒排索引优先' });
  writer.addDecision(pockets.web.pocketDir, { title: '用倒排索引', decision: '倒排索引优先' });
  writer.addRequirement(pockets.api.pocketDir, { text: '支持 token 刷新' });
  writer.addRequirement(pockets.web.pocketDir, { text: '支持 token 刷新' });
  writer.updatePreferences(pockets.api.pocketDir, { key: 'language', value: '中文' });
  writer.updatePreferences(pockets.web.pocketDir, { key: 'language', value: '中文' });
  writer.updatePreferences(pockets.web.pocketDir, { key: 'style', value: 'tabs' });
  writer.updateIndexPrefCount(pockets.api.pocketDir);
  writer.updateIndexPrefCount(pockets.web.pocketDir);

  runYuan(['workspace', 'init', '--name', 'dualrun', '--json'], root);
  for (const name of ['api', 'web']) {
    runYuan(['workspace', 'add', name, pockets[name].projectDir, '--json'], root);
  }
  // 知识库：走真实 CLI 的 build → apply，不手写 K 文件格式。
  runYuan(['workspace', 'knowledge', 'build', '--json'], root);
  runYuan(['workspace', 'knowledge', 'apply', '--yes', '--activate', '--json'], root);

  return { root, pockets };
}

/**
 * 独立装配路径：每个口袋一张 v4 图，节点 id 加口袋前缀。
 *
 * 必须走快照的 nodeGraph —— 裸 buildNodeGraph 不带 Evidence 节点，而工作区图
 * 与 store 用的都是带 Evidence 的那张图，拿裸图对照比的不是同一个投影。
 */
function buildCandidate(root) {
  const manifest = readManifest(root);
  const nodes = [];
  const edges = [];
  const perPocket = {};
  for (const entry of manifest.pockets || []) {
    const resolved = resolvePocket(root, entry);
    const graph = createSnapshot(resolved.pocketDir).nodeGraph;
    perPocket[entry.name] = { nodes: graph.nodes.length, edges: (graph.edges || []).length };
    for (const node of graph.nodes) {
      nodes.push(Object.assign({}, node, {
        id: entry.name + ':' + node.id,
        pocket: entry.name,
      }));
    }
    for (const edge of graph.edges || []) {
      edges.push(Object.assign({}, edge, {
        from: entry.name + ':' + edge.from,
        to: entry.name + ':' + edge.to,
        pocket: entry.name,
      }));
    }
  }
  return { nodes, edges, perPocket };
}

function countBy(list, key) {
  const out = {};
  for (const item of list) {
    const value = typeof key === 'function' ? key(item) : item[key];
    out[value] = (out[value] || 0) + 1;
  }
  return out;
}

function edgeKey(edge) {
  return edge.from + '\u0000' + edge.type + '\u0000' + edge.to;
}

function report(fixture) {
  const { root } = fixture;
  const workspace = wg.ensureWorkspaceGraph(root).graph;
  const candidate = buildCandidate(root);

  const wsNodes = workspace.nodes || [];
  const wsEdges = workspace.edges || [];
  const canonicalNodes = wsNodes.filter((node) => node.layer === 'canonical');
  const annotationNodes = wsNodes.filter((node) => node.layer === 'annotation');
  const canonicalEdges = wsEdges.filter((edge) => edge.layer === 'canonical');
  const annotationEdges = wsEdges.filter((edge) => edge.layer !== 'canonical');

  const wsById = new Map(canonicalNodes.map((node) => [node.id, node]));
  const candById = new Map(candidate.nodes.map((node) => [node.id, node]));

  const matched = [];
  const unexplainedNodes = [];
  for (const [id, node] of candById) {
    if (wsById.has(id)) matched.push({ workspace: wsById.get(id), candidate: node });
    else unexplainedNodes.push({ id, type: node.type, reason: 'missing-in-workspace' });
  }
  for (const [id, node] of wsById) {
    if (!candById.has(id)) unexplainedNodes.push({ id, type: node.type, reason: 'extra-in-workspace' });
  }

  // 层边界是这次的**核心断言**：注记类型不许进规范层，规范类型不许掉进注记层。
  for (const node of canonicalNodes) {
    if (CANONICAL_NODE_TYPES.indexOf(node.type) === -1) {
      unexplainedNodes.push({ id: node.id, type: node.type, reason: 'annotation-type-in-canonical-layer' });
    }
  }
  for (const node of annotationNodes) {
    if (ANNOTATION_NODE_TYPES.indexOf(node.type) === -1) {
      unexplainedNodes.push({ id: node.id, type: node.type, reason: 'canonical-type-in-annotation-layer' });
    }
  }

  const wsEdgeKeys = new Set(canonicalEdges.map(edgeKey));
  const candEdgeKeys = new Set(candidate.edges.map(edgeKey));
  const unexplainedEdges = [];
  for (const edge of candidate.edges) {
    if (!wsEdgeKeys.has(edgeKey(edge))) {
      unexplainedEdges.push({ from: edge.from, to: edge.to, type: edge.type, reason: 'missing-in-workspace' });
    }
  }
  for (const edge of canonicalEdges) {
    if (!candEdgeKeys.has(edgeKey(edge))) {
      unexplainedEdges.push({ from: edge.from, to: edge.to, type: edge.type, reason: 'extra-in-workspace' });
    }
  }
  for (const edge of annotationEdges) {
    if (ANNOTATION_EDGE_TYPES.indexOf(edge.type) === -1) {
      unexplainedEdges.push({
        from: edge.from, to: edge.to, type: edge.type, reason: 'canonical-edge-in-annotation-layer',
      });
    }
  }

  // 规范化：候选侧本来就是纯 v4 记录（工作区侧多了 pocket / layer / date 等
  // 展示字段，而 projectNode 对未知字段是报错不是丢弃，所以只能拿候选侧投影）。
  const canonNodeFailures = [];
  for (const node of candidate.nodes) {
    const bare = Object.assign({}, node);
    delete bare.pocket;
    try {
      prim.projectNode(bare);
    } catch (e) {
      canonNodeFailures.push({ id: node.id, code: e.code || null, message: e.message });
    }
  }
  const canonEdgeFailures = [];
  for (const edge of candidate.edges) {
    const bare = Object.assign({}, edge);
    delete bare.pocket;
    try {
      prim.projectEdge(bare);
    } catch (e) {
      canonEdgeFailures.push({ from: edge.from, to: edge.to, type: edge.type, code: e.code || null, message: e.message });
    }
  }

  // 派生边：不在缓存图里，是 `--expand --graph-edges` 时才按组计算的。
  // 单独量它们，是因为它们**完全依赖注记层**（tag / pref / file / 日期），
  // 最容易「悄悄消失」的正是这一块。
  const derived = wg.deriveWorkspaceEdges(wsNodes, wsEdges, { groups: wg.GRAPH_EDGE_GROUPS });

  return {
    schema: 'dualrun-workspace/v2',
    graphSchema: prim.GRAPH_SCHEMA,
    canonicalizationVersion: prim.CANONICALIZATION_VERSION,
    fixture: {
      root,
      pockets: Object.keys(fixture.pockets),
      knowledgeNotes: annotationNodes.filter((node) => node.type === 'K').length,
    },
    workspace: {
      nodes: wsNodes.length,
      edges: wsEdges.length,
      canonicalNodes: canonicalNodes.length,
      annotationNodes: annotationNodes.length,
      canonicalEdges: canonicalEdges.length,
      annotationEdges: annotationEdges.length,
      nodeTypes: countBy(wsNodes, 'type'),
      edgeTypes: countBy(wsEdges, 'type'),
    },
    candidate: {
      nodes: candidate.nodes.length,
      edges: candidate.edges.length,
      nodeTypes: countBy(candidate.nodes, 'type'),
      edgeTypes: countBy(candidate.edges, 'type'),
      perPocket: candidate.perPocket,
    },
    alignment: {
      matched: matched.length,
      matchedSample: matched.slice(0, 6).map((pair) => pair.workspace.id),
      annotationOnly: annotationNodes.length,
      annotationOnlyIds: annotationNodes.map((node) => node.id),
      candidateOnly: candidate.nodes.length - matched.length,
      candidateOnlyTypes: countBy(unexplainedNodes.filter((node) => node.reason === 'missing-in-workspace'), 'type'),
      unexplainedNodes,
    },
    edges: {
      mapped: countBy(candidate.edges, 'type'),
      unexplained: unexplainedEdges,
      annotationByType: countBy(annotationEdges, 'type'),
      derived: {
        total: derived.edges.length,
        byType: countBy(derived.edges, 'type'),
        stats: derived.stats,
        note: 'derived at expand time from the annotation layer (tag / pref / file / date); never cached',
      },
    },
    canonicalization: {
      nodeFailures: canonNodeFailures,
      edgeFailures: canonEdgeFailures,
    },
  };
}

function printHuman(result) {
  const line = (text) => process.stdout.write(text + '\n');
  line('ContextPocket 工作区图双路对照（工作区图 vs 每口袋独立投影）');
  line('  graph schema      ' + result.graphSchema + ' / ' + result.canonicalizationVersion);
  line('  夹具              口袋 ' + result.fixture.pockets.join(', ')
    + ' · 知识笔记 ' + result.fixture.knowledgeNotes);
  line('');
  line('[1] 规模');
  line('  工作区图          节点 ' + result.workspace.nodes + '（规范 ' + result.workspace.canonicalNodes
    + ' + 注记 ' + result.workspace.annotationNodes + '）  边 ' + result.workspace.edges
    + '（规范 ' + result.workspace.canonicalEdges + ' + 注记 ' + result.workspace.annotationEdges + '）');
  line('  每口袋投影        节点 ' + result.candidate.nodes + '  边 ' + result.candidate.edges);
  line('  工作区节点类型    ' + JSON.stringify(result.workspace.nodeTypes));
  line('  工作区边类型      ' + JSON.stringify(result.workspace.edgeTypes));
  line('');
  line('[2] 规范层对齐（id 逐条相同）');
  line('  对齐              ' + result.alignment.matched);
  line('  仅注记层          ' + result.alignment.annotationOnly + ' 条（不进规范字节）');
  line('  仅候选            ' + result.alignment.candidateOnly + ' 条  '
    + JSON.stringify(result.alignment.candidateOnlyTypes));
  line('  待查（无解释）    ' + result.alignment.unexplainedNodes.length);
  for (const node of result.alignment.unexplainedNodes) {
    line('    - ' + node.id + ' (' + node.type + ') · ' + node.reason);
  }
  line('');
  line('[3] 边');
  line('  规范层按类型      ' + JSON.stringify(result.edges.mapped));
  line('  注记层按类型      ' + JSON.stringify(result.edges.annotationByType));
  line('  待查（无解释）    ' + result.edges.unexplained.length);
  for (const edge of result.edges.unexplained) {
    line('    - ' + edge.from + ' --' + edge.type + '--> ' + edge.to + ' · ' + edge.reason);
  }
  line('');
  line('[3.1] 派生边（展开时计算，不进缓存）');
  line('  合计              ' + result.edges.derived.total + '  ' + JSON.stringify(result.edges.derived.byType));
  line('  依赖              ' + result.edges.derived.note);
  line('');
  line('[4] 规范化（候选侧按 v4 字段表投影）');
  line('  节点失败          ' + result.canonicalization.nodeFailures.length);
  for (const failure of result.canonicalization.nodeFailures.slice(0, 5)) {
    line('    - ' + failure.id + ' ' + (failure.code || '') + ' ' + failure.message);
  }
  line('  边失败            ' + result.canonicalization.edgeFailures.length);
  for (const failure of result.canonicalization.edgeFailures.slice(0, 5)) {
    line('    - ' + failure.from + ' --' + failure.type + '--> ' + failure.to + ' '
      + (failure.code || '') + ' ' + failure.message);
  }
  line('');
  const clean = result.alignment.unexplainedNodes.length === 0 && result.edges.unexplained.length === 0;
  line('[5] 结论');
  line('  意外 / 待查       ' + (clean ? '0' : '不为 0，见上'));
  line('  注记层承载        ' + result.alignment.annotationOnly + ' 个节点 + '
    + Object.keys(result.edges.annotationByType).length + ' 类边');
}

function main() {
  const fixture = makeFixture();
  let result;
  try {
    result = report(fixture);
  } finally {
    if (!KEEP) fs.rmSync(fixture.root, { recursive: true, force: true });
  }
  if (JSON_OUT) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else printHuman(result);

  if (STRICT) {
    const clean = result.alignment.unexplainedNodes.length === 0
      && result.edges.unexplained.length === 0
      && result.canonicalization.nodeFailures.length === 0
      && result.canonicalization.edgeFailures.length === 0;
    process.exit(clean ? 0 : 1);
  }
}

if (require.main === module) main();

module.exports = { makeFixture, report };
