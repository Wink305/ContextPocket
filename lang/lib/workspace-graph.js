'use strict';

/**
 * ContextPocket yuan — 工作区时间图（阶段 A）
 *
 * 把各口袋的单口袋图合并成一张限定 id 的工作区图，并补上显式跨口袋引用边：
 *   api:T5 --x-ref--> web:T9
 *
 * 时间轴用 WHEN 日期（不是数字 T id）：数字 T 只在同一口袋内可比。
 * 缓存放工作区 .contextpocket/workspace-graph.json，按口袋签名增量重建；
 * 不写任何口袋文件，也不改 format v2。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { readManifest, resolvePocket, cacheDir } = require('./workspace');
const { GRAPH_SOURCE_FILES } = require('./links');
const { parseLogAll, parsePreferences } = require('./parser');
const { createSnapshot } = require('./memory-snapshot');
const { whenDate } = require('./recap');
const {
  blockText,
  parseCrossRefs,
  normalizeKey,
  daysBetween,
  expandByDate,
} = require('./graph-core');
const { writeAtomic } = require('./io');
const { readKnowledgeBase, knowledgeSignature } = require('./workspace-knowledge');
// 排序必须与 ICU 版本无关：localeCompare 会随语言环境漂，裸 `<` 遇到代理对会排反。
const { compareByCodePoint } = require('./graph-primitives');
const { inventoryOfSource } = require('./derive-blocks');

// 字符串 schema 标识，与 node-graph/v4 同一命名规则。旧缓存写的是整数 3，
// readWorkspaceGraph 只认这个字符串，所以升级后旧缓存会被识别并原地重建。
//
// v4 → v5 是**词汇表变更**，不是版本号洁癖：v4 时代工作区图说的是 legacy 词汇
// （T/ADR/R/pref/K、modifies/decided-in），而 `node-graph/v4` 是另一套（Event/Claim/
// Evidence/File、affects/supports）。两个「v4」指不同的东西，是收编期最容易误读的地方。
// v5 起工作区图的规范层就是 `node-graph/v4` 投影，缓存串换掉，旧缓存自然重建。
const WORKSPACE_GRAPH_VERSION = 'workspace-graph/v5';
const WORKSPACE_GRAPH_FILE = 'workspace-graph.json';

// 规范层：`node-graph/v4` 的节点与边，进规范字节、参与 graphRoot。
const CANONICAL_NODE_TYPES = ['Event', 'Claim', 'Evidence', 'File'];
const CANONICAL_EDGE_TYPES = [
  'affects', 'depends-on', 'supports', 'refutes', 'verifies', 'violates',
  'supersedes', 'corrects', 'implements', 'assumed-in', 'declared',
  'hypothetical', 'predicts',
];
// 注记层：Yuan 独有的检索与聚合结构，**不进规范字节、不参与 graphRoot**。
// v4 的 NODE_TYPES / EDGE_TYPES 对这 11 个类型没有落点，硬塞会污染图身份
// （`DECISIONS-3.8` §4.2 决策 1、2；`docs/GRAPH-SCHEMAS.md` §1）。
const ANNOTATION_NODE_TYPES = ['tag', 'pref', 'K'];
const ANNOTATION_EDGE_TYPES = [
  'tagged', 'updated-in', 'x-ref', 'derived-from', 'covers', 'contradicts', 'duplicate-of',
];

// `context --schema` 输出的词汇表：两层都列，并标明各自是否参与图根。
const SCHEMA_NODE_TYPES = CANONICAL_NODE_TYPES.concat(ANNOTATION_NODE_TYPES);
const SCHEMA_EDGE_TYPES = CANONICAL_EDGE_TYPES.concat(ANNOTATION_EDGE_TYPES, [
  'duplicate-adr', 'duplicate-req', 'duplicate-pref', 'shared-file',
  'same-tag', 'temporal-near',
]);

// 工作区图比 quan 的单口袋图多一个 preferences.md：偏好节点参与 duplicate-pref。
const WORKSPACE_GRAPH_SOURCE_FILES = GRAPH_SOURCE_FILES.concat(['preferences.md']);

const GRAPH_EDGE_GROUPS = ['duplicate', 'shared-file', 'tag', 'near'];
const EDGE_TYPES_BY_GROUP = {
  duplicate: ['duplicate-adr', 'duplicate-req', 'duplicate-pref', 'updated-in'],
  'shared-file': ['shared-file'],
  tag: ['same-tag'],
  near: ['temporal-near'],
};
// 这些节点本身不是内容结果，只在跨口袋命中时作为桥接显示。
const BRIDGE_TYPES_BY_GROUP = {
  duplicate: ['pref'],
  'shared-file': ['File'],
  tag: ['tag'],
};

// 同一个 key 在太多口袋出现时只取字典序前 N 个口袋，避免 package.json 这类枢纽爆炸。
const MAX_GROUP = 5;
const MAX_NEAR_PER_KEY = 20;
const MAX_NEAR_PAIRS = 400;
const MAX_DERIVED_EDGES = 2000;

// 规范层默认返回的类型：Event 是轮次 / ADR / 需求 / 知识笔记的 v4 形态，Claim 是其中的断言。
// K 也默认返回：知识笔记是内容（不是标签），从来源轮次一跳可达，正是 `--expand` 想要的
// 「相关上下文」。tag / pref 只在显式开组时作为桥接出现。
const DEFAULT_CANONICAL_RESULT_TYPES = ['Event', 'Claim', 'K'];

function workspaceGraphPath(root) {
  return path.join(cacheDir(root), WORKSPACE_GRAPH_FILE);
}

/**
 * 口袋签名：图的每个源文件的**内容哈希**。
 *
 * 3.8 起不再用 `mtimeMs + size`。旧栅栏会漏掉改动：同一次写入内改写、工具保留
 * mtime、还原到相同大小这三种情况下，内容变了但 size 与 mtime 都没变，缓存不会
 * 失效，于是继续返回旧图 —— 违反不变量 2（增量结果必须与全量逐字节一致）。
 *
 * 只读正文、不 stat 时间戳，所以签名本身不含任何「文件时间」信息，
 * 与不变量 5（不用 mtime 推断事实时间）一致；内容哈希同时是可被替换的栅栏，
 * 也是可复核的身份 —— 同一份内容在任何机器上得到同一个签名。
 *
 * 缺文件用 `missing` 字面量：读不到就不替它编一个哈希。
 *
 * @param {string} pocketDir
 * @returns {Object<string, string>} 源文件名 → `sha256:<hex>` 或 'missing'
 */
function pocketSignature(pocketDir) {
  const signature = {};
  for (const name of WORKSPACE_GRAPH_SOURCE_FILES) {
    let bytes;
    try {
      bytes = fs.readFileSync(path.join(pocketDir, name));
    } catch (e) {
      signature[name] = 'missing';
      continue;
    }
    signature[name] = 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
  }
  return signature;
}

function sameSignature(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

function sameKnowledgeSignature(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

function readWorkspaceGraph(root) {
  const file = workspaceGraphPath(root);
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!data || data.version !== WORKSPACE_GRAPH_VERSION
      || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) return null;
    const nodeById = new Map(data.nodes.map((node) => [node.id, node]));
    const crossRefsValid = data.edges.every((edge) => {
      if (edge.type !== 'x-ref') return true;
      const target = nodeById.get(edge.to);
      // 跨口袋引用只允许指向 Event 或 File：`Claim` 的 id 是内容哈希，断言文本一改
      // id 就变，拿它当跨口袋锚点会在下一次编辑后静默断链（`DECISIONS-3.8` §4.2）。
      return !!target && (target.type === 'Event' || target.type === 'File');
    });
    if (!crossRefsValid) return null;
    return data;
  } catch (e) {
    return null;
  }
}

/**
 * 规范层节点：`node-graph/v4` 投影加口袋前缀。
 *
 * 为什么还留 `date`：v4 只有 `occurredAt`（epoch day），而显示、`--as-of` 切片与
 * 时间近邻都按 `YYYY-MM-DD` 比较。两个都留，且同源 —— 都从轮次日期来，
 * 不引入第二套时间。
 */
function qualifyCanonicalNode(node, pocket, dateByT) {
  const recordedAt = node.recordedAt === undefined ? null : node.recordedAt;
  const provenance = node.provenance || null;
  let date = null;
  if (recordedAt !== null && dateByT.has(recordedAt)) date = dateByT.get(recordedAt);
  return {
    id: pocket + ':' + node.id,
    pocket,
    type: node.type,
    rawId: node.id,
    legacyId: node.legacyId === undefined ? null : node.legacyId,
    legacyType: (provenance && provenance.legacyType) || null,
    layer: 'canonical',
    label: node.label || '',
    archived: !!(provenance && provenance.archived),
    status: node.status,
    date,
    dateFrom: date,
    dateTo: null,
    occurredAt: node.occurredAt === undefined ? null : node.occurredAt,
    recordedAt,
    validFrom: node.validFrom === undefined ? null : node.validFrom,
    validTo: node.validTo === undefined ? null : node.validTo,
    provenance,
  };
}

function qualifyCanonicalEdge(edge, pocket) {
  const strength = edge.evidenceStrength || 'strong';
  return {
    from: pocket + ':' + edge.from,
    to: pocket + ':' + edge.to,
    type: edge.type,
    // 遍历只认 strong / weak 两档：`inferred` 与 weak 同等对待（都不当强证据）。
    evidence: strength === 'strong' ? 'strong' : 'weak',
    evidenceStrength: strength,
    basis: edge.basis || null,
    scope: 'intra',
    layer: 'canonical',
    pocket,
    date: null,
    occurredAt: edge.occurredAt === undefined ? null : edge.occurredAt,
    source: edge.source || null,
    tId: edge.recordedAt === undefined ? null : edge.recordedAt,
  };
}

/**
 * 注记层：`tag` 节点 + `tagged` 边。
 *
 * 来源是 v4 Event 的 `provenance.tags`（node-graph 从块标题的 Tags 行收集），
 * 不再解析一遍 log.md —— 同一份事实只解析一次，两条路径不会对同一块给出不同标签。
 * tag 是注记不是断言：v4 的 `NODE_TYPES` 里没有它，所以它不参与 `graphRoot`。
 */
function annotationTagNodes(canonicalNodes, pocket) {
  const nodes = [];
  const edges = [];
  const seen = new Set();
  for (const node of canonicalNodes) {
    const tags = (node.provenance && node.provenance.tags) || [];
    for (const raw of tags) {
      const name = String(raw).trim();
      if (!name) continue;
      const id = pocket + ':tag:' + name;
      if (!seen.has(id)) {
        seen.add(id);
        nodes.push({
          id,
          pocket,
          type: 'tag',
          rawId: 'tag:' + name,
          layer: 'annotation',
          label: name,
          archived: false,
          status: undefined,
          date: node.date || null,
          dateFrom: null,
          dateTo: null,
          occurredAt: null,
          recordedAt: null,
          validFrom: null,
          validTo: null,
        });
      }
      edges.push({
        from: node.id,
        to: id,
        type: 'tagged',
        evidence: 'strong',
        evidenceStrength: 'strong',
        basis: 'block-tag',
        scope: 'intra',
        layer: 'annotation',
        pocket,
        date: node.date || null,
        occurredAt: null,
        source: 'log.md',
        tId: node.recordedAt,
      });
    }
  }
  return { nodes, edges };
}

/**
 * 注记层：偏好节点 + `updated-in` 边。
 *
 * preferences.md 只有文件级 `# Preferences · T<n>`，没有逐行时间：节点日期取该文件
 * 最后更新的轮次日期，`updated-in` 也指向那个轮次 —— 边端点是 v4 形态的 Event，
 * 所以缓存里不存在「注记层指向 legacy id」这种半截状态。
 */
function annotationPreferenceNodes(preferences, pocket, dateByT) {
  const latestT = (preferences && preferences.latestT) || 0;
  const latestDate = latestT > 0 ? (dateByT.get(latestT) || null) : null;
  const nodes = [];
  const edges = [];
  const seen = new Map();

  for (const text of (preferences && preferences.items) || []) {
    const colon = text.indexOf(':');
    const key = normalizeKey(colon > -1 ? text.slice(0, colon) : text);
    const value = colon > -1 ? normalizeKey(text.slice(colon + 1)) : '';
    if (!key) continue;

    const base = 'pref:' + key;
    const count = (seen.get(base) || 0) + 1;
    seen.set(base, count);
    const rawId = count === 1 ? base : base + '#' + count;
    const id = pocket + ':' + rawId;
    nodes.push({
      id,
      pocket,
      type: 'pref',
      rawId,
      layer: 'annotation',
      label: key + (value ? ': ' + value : ''),
      prefKey: key,
      prefValue: value,
      archived: false,
      status: undefined,
      date: latestDate,
      dateFrom: latestDate,
      dateTo: null,
      occurredAt: null,
      recordedAt: null,
      validFrom: latestT || null,
      validTo: null,
    });
    if (latestT > 0) {
      edges.push({
        from: id,
        to: pocket + ':event:T' + latestT,
        type: 'updated-in',
        evidence: 'weak',
        evidenceStrength: 'weak',
        basis: 'preferences-header',
        scope: 'intra',
        layer: 'annotation',
        pocket,
        date: latestDate,
        occurredAt: null,
        source: 'preferences.md',
        tId: latestT,
      });
    }
  }
  return { nodes, edges };
}

function buildPocket(entry, resolved) {
  // 规范层直接取 `node-graph/v4` 投影：工作区不再自己从 legacy 图派生一套词汇。
  // 必须走 createSnapshot —— 裸 buildNodeGraph 不带 Evidence 节点（缺快照来源），
  // 工作区图会比单口袋图少一层证据，而那种缺失是静默的。
  const snapshot = createSnapshot(resolved.pocketDir);
  const graph = snapshot.nodeGraph;
  const log = parseLogAll(resolved.pocketDir);
  const preferences = parsePreferences(resolved.pocketDir);

  const dateByT = new Map();
  for (const block of log.blocks) {
    dateByT.set(block.id, whenDate(block) || null);
  }

  const canonicalNodes = graph.nodes.map((node) => qualifyCanonicalNode(node, entry.name, dateByT));
  const canonicalEdges = graph.edges.map((edge) => qualifyCanonicalEdge(edge, entry.name));
  const tags = annotationTagNodes(canonicalNodes, entry.name);
  const prefs = annotationPreferenceNodes(preferences, entry.name, dateByT);

  const nodes = canonicalNodes.concat(tags.nodes, prefs.nodes);
  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges = canonicalEdges.concat(tags.edges, prefs.edges)
    .filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to));

  const crossRefs = [];
  for (const block of log.blocks) {
    const text = blockText(block);
    if (!text) continue;
    for (const ref of parseCrossRefs(text)) {
      if (ref.pocket === entry.name) continue;
      crossRefs.push({
        fromT: block.id,
        toPocket: ref.pocket,
        toT: ref.tId,
        date: dateByT.get(block.id) || null,
      });
    }
  }

  return {
    ok: true,
    path: entry.path,
    signature: pocketSignature(resolved.pocketDir),
    builtAt: new Date().toISOString(),
    nodes,
    edges,
    crossRefs,
  };
}

function crossEdgesFrom(pockets, nodeIds) {
  const edges = [];
  const seen = new Set();
  let dangling = 0;
  for (const [pocketName, pocket] of Object.entries(pockets)) {
    for (const ref of pocket.crossRefs || []) {
      // 收编后轮次节点是 `pocket:event:T<n>`。端点必须按图里的形态拼，
      // 否则每条跨口袋引用都会变成「dangling」，而计数看起来只是「少了点东西」。
      const from = pocketName + ':event:T' + ref.fromT;
      const to = ref.toPocket + ':event:T' + ref.toT;
      if (!nodeIds.has(from) || !nodeIds.has(to)) {
        dangling += 1;
        continue;
      }
      const key = from + '|' + to + '|x-ref';
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        from,
        to,
        type: 'x-ref',
        evidence: 'strong',
        evidenceStrength: 'strong',
        basis: 'qualified-ref',
        scope: 'cross',
        layer: 'annotation',
        date: ref.date || null,
        occurredAt: null,
        source: pocketName,
        tId: ref.fromT,
      });
    }
  }
  return { edges, dangling };
}

function summarize(nodes, edges, dangling) {
  const byType = {};
  for (const node of nodes) byType[node.type] = (byType[node.type] || 0) + 1;
  const byEdgeType = {};
  for (const edge of edges) byEdgeType[edge.type] = (byEdgeType[edge.type] || 0) + 1;
  return {
    nodes: nodes.length,
    edges: edges.length,
    intraEdges: edges.filter((edge) => edge.scope === 'intra').length,
    crossPocketEdges: edges.filter((edge) => edge.scope === 'cross').length,
    danglingCrossRefs: dangling,
    byType,
    byEdgeType,
  };
}

function stalePockets(root, manifest, cache) {
  const stale = [];
  const cached = (cache && cache.pockets) || {};
  for (const entry of manifest.pockets) {
    const resolved = resolvePocket(root, entry);
    const signature = resolved.exists ? pocketSignature(resolved.pocketDir) : null;
    const previous = cached[entry.name];
    if (!previous || previous.ok === false || previous.path !== entry.path
      || !sameSignature(previous.signature, signature)) {
      stale.push(entry.name);
    }
  }
  for (const name of Object.keys(cached)) {
    if (!manifest.pockets.some((entry) => entry.name === name)) stale.push(name);
  }
  return [...new Set(stale)].sort();
}

/**
 * 只读检查：不解析、不重建，只比对源文件的内容哈希。
 */
function inspectWorkspaceGraph(root) {
  const cache = readWorkspaceGraph(root);
  const file = workspaceGraphPath(root);
  if (!cache) {
    return {
      present: false, fresh: false, path: file,
      nodes: 0, edges: 0, crossPocketEdges: 0,
      knowledgeNodes: 0, knowledgeEdges: 0, staleKnowledge: true,
    };
  }
  let stale = [];
  let staleKnowledge = true;
  try {
    const manifest = readManifest(root);
    stale = stalePockets(root, manifest, cache);
    staleKnowledge = !sameKnowledgeSignature(
      cache.knowledge && cache.knowledge.signature,
      knowledgeSignature(root)
    );
  } catch (e) {
    stale = ['(manifest unavailable)'];
  }
  return {
    present: true,
    fresh: stale.length === 0 && !staleKnowledge,
    path: file,
    nodes: cache.nodes.length,
    edges: cache.edges.length,
    crossPocketEdges: (cache.stats && cache.stats.crossPocketEdges) || 0,
    danglingCrossRefs: (cache.stats && cache.stats.danglingCrossRefs) || 0,
    knowledgeNodes: (cache.knowledge && cache.knowledge.nodes) || 0,
    knowledgeEdges: (cache.knowledge && cache.knowledge.edges) || 0,
    staleKnowledge,
    builtAt: cache.generatedAt || null,
    stalePockets: stale,
  };
}

/**
 * 知识来源 → 图里的节点 id。
 *
 * `shape` 是**正在构建的那张图**的 id 形态，不是来源的形态：legacy 图要 `pocket:T5`，
 * v4 图要 `pocket:event:T5`。两种输入形态都认（`pocket:T5` 与 `pocket:event:T5`），
 * 否则一份 v4 形状的知识索引会静默丢掉全部来源边。
 */
function knowledgeSourceNodeId(ref, shape) {
  const value = String(ref || '').trim();
  const prefix = shape === 'v4' ? 'event:' : '';
  const turn = /^([a-z][a-z0-9_-]*):(?:event:)?(T\d+)$/.exec(value);
  if (turn) return turn[1] + ':' + prefix + turn[2];
  const adr = /^([a-z][a-z0-9_-]*):(?:event:)?ADR-(\d+)$/.exec(value);
  if (adr) return adr[1] + ':' + prefix + 'adr:ADR-' + adr[2];
  const req = /^([a-z][a-z0-9_-]*):(?:event:)?R(\d+)$/.exec(value);
  if (req) return req[1] + ':' + prefix + 'req:R' + req[2];
  if (/^[a-z][a-z0-9_-]*:(file|tag|pref):/.test(value)) return value;
  return null;
}

function knowledgeRefTurn(ref) {
  const match = /:T(\d+)$/.exec(String(ref || ''));
  return match ? parseInt(match[1], 10) : null;
}

/**
 * knowledge/ → K 节点与 derived-from 边。纯派生，不写缓存。
 * 节点 id 统一 kb:K-0001；来源必须已经限定到口袋。
 */
function buildKnowledgeGraph(root, options) {
  const shape = (options && options.shape) || 'legacy';
  const kb = readKnowledgeBase(root);
  const nodes = [];
  const edges = [];
  if (!kb.present || kb.notes.length === 0) return { nodes, edges };

  const topics = new Map();
  for (const note of kb.notes) {
    const id = 'kb:' + note.id;
    const sourceIds = [...new Set(note.sources.map((ref) => knowledgeSourceNodeId(ref, shape)).filter(Boolean))];
    const turns = note.sources.map(knowledgeRefTurn).filter((value) => value !== null);
    const maxT = turns.length > 0 ? Math.max(...turns) : null;
    nodes.push({
      id,
      pocket: 'kb',
      type: 'K',
      rawId: note.id,
      label: note.title,
      topic: note.topic,
      kKind: note.kind,
      status: note.status,
      confidence: note.confidence,
      date: note.updated || null,
      sourceCount: sourceIds.length,
      archived: note.status === 'archived',
      recordedAt: maxT,
      validFrom: maxT,
      validTo: null,
    });
    for (const target of sourceIds) {
      edges.push({
        from: id,
        to: target,
        type: 'derived-from',
        evidence: 'strong',
        basis: 'knowledge-index',
        scope: 'cross',
        date: note.updated || null,
        source: 'knowledge/index.md',
        tId: knowledgeRefTurn(note.sources.find((ref) => knowledgeSourceNodeId(ref, shape) === target) || ''),
        recordedAt: maxT,
        validFrom: maxT,
        validTo: null,
      });
      if (target.includes(':tag:') || target.includes(':file:')) {
        edges.push({
          from: id,
          to: target,
          type: 'covers',
          evidence: 'strong',
          basis: 'knowledge-index',
          scope: 'cross',
          date: note.updated || null,
          source: 'knowledge/index.md',
          tId: null,
          recordedAt: maxT,
          validFrom: maxT,
          validTo: null,
        });
      }
    }
    for (const target of note.supersedes) {
      edges.push({
        from: id,
        to: 'kb:' + target,
        type: 'supersedes',
        evidence: 'strong',
        basis: 'knowledge-index',
        scope: 'cross',
        date: note.updated || null,
        source: 'knowledge/index.md',
        tId: null,
        recordedAt: maxT,
        validFrom: maxT,
        validTo: null,
      });
    }
    for (const target of note.conflicts) {
      edges.push({
        from: id,
        to: 'kb:' + target,
        type: 'contradicts',
        evidence: 'weak',
        basis: 'knowledge-index',
        scope: 'cross',
        date: note.updated || null,
        source: 'knowledge/index.md',
        tId: null,
        recordedAt: maxT,
        validFrom: maxT,
        validTo: null,
      });
    }
    const key = note.topic;
    if (key) {
      if (!topics.has(key)) topics.set(key, []);
      topics.get(key).push(id);
    }
  }
  for (const ids of topics.values()) {
    const sorted = ids.slice().sort();
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        edges.push({
          from: sorted[i],
          to: sorted[j],
          type: 'duplicate-of',
          evidence: 'weak',
          basis: 'knowledge-topic',
          scope: 'cross',
          date: null,
          source: 'knowledge/index.md',
          tId: null,
          recordedAt: null,
          validFrom: null,
          validTo: null,
        });
      }
    }
  }
  return { nodes, edges };
}

/**
 * 确保缓存存在且新鲜；只重建 stale 口袋，跨口袋边用缓存的 crossRefs 全量重算。
 *
 * @param {string} root
 * @param {object} [options]
 * @param {boolean} [options.force]
 * @returns {{graph: object, cacheStatus: string, rebuiltPockets: string[], stats: object, path: string}}
 */
function ensureWorkspaceGraph(root, options = {}) {
  const manifest = readManifest(root);
  const cache = options.force ? null : readWorkspaceGraph(root);
  const stale = cache
    ? stalePockets(root, manifest, cache)
    : manifest.pockets.map((entry) => entry.name);
  const knowledgeSig = knowledgeSignature(root);
  const knowledgeStale = !cache || !sameKnowledgeSignature(cache.knowledge && cache.knowledge.signature, knowledgeSig);

  if (cache && stale.length === 0 && !knowledgeStale) {
    return {
      graph: { nodes: cache.nodes, edges: cache.edges, stats: cache.stats },
      cacheStatus: 'fresh',
      rebuiltPockets: [],
      stats: cache.stats,
      path: workspaceGraphPath(root),
    };
  }

  const pockets = {};
  const nodes = [];
  const intraEdges = [];
  const rebuilt = [];

  for (const entry of manifest.pockets) {
    const previous = cache && cache.pockets && cache.pockets[entry.name];
    const resolved = resolvePocket(root, entry);
    const signature = resolved.exists ? pocketSignature(resolved.pocketDir) : null;
    const reusable = previous && previous.ok !== false && previous.path === entry.path
      && sameSignature(previous.signature, signature);

    if (reusable) {
      pockets[entry.name] = previous;
      for (const node of cache.nodes) {
        if (node.pocket === entry.name) nodes.push(node);
      }
      for (const edge of cache.edges) {
        if (edge.scope === 'intra' && edge.pocket === entry.name) intraEdges.push(edge);
      }
      continue;
    }

    rebuilt.push(entry.name);
    if (!resolved.exists) {
      pockets[entry.name] = {
        ok: false,
        error: 'missing ContextPocket/log.md',
        path: entry.path,
        signature,
        builtAt: new Date().toISOString(),
        nodes: 0,
        edges: 0,
        crossRefs: [],
      };
      continue;
    }

    let built;
    try {
      built = buildPocket(entry, resolved);
    } catch (e) {
      pockets[entry.name] = {
        ok: false,
        error: e.message,
        path: entry.path,
        signature,
        builtAt: new Date().toISOString(),
        nodes: 0,
        edges: 0,
        crossRefs: [],
      };
      continue;
    }

    pockets[entry.name] = {
      ok: true,
      path: entry.path,
      signature: built.signature,
      builtAt: built.builtAt,
      nodes: built.nodes.length,
      edges: built.edges.length,
      crossRefs: built.crossRefs,
    };
    nodes.push(...built.nodes);
    intraEdges.push(...built.edges);
  }

  // 知识库是工作区级派生物，节点 id 保持 `kb:<id>`，来源端要落到 v4 形态的 Event。
  const knowledge = buildKnowledgeGraph(root, { shape: 'v4' });
  for (const node of knowledge.nodes) node.layer = 'annotation';
  nodes.push(...knowledge.nodes);

  nodes.sort((a, b) => compareByCodePoint(a.id, b.id));
  const nodeIds = new Set(nodes.map((node) => node.id));
  const knowledgeEdges = knowledge.edges.filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to));
  for (const edge of knowledgeEdges) edge.layer = 'annotation';
  const cross = crossEdgesFrom(pockets, nodeIds);
  const edges = intraEdges.concat(knowledgeEdges, cross.edges);
  edges.sort((a, b) => compareByCodePoint(a.from, b.from)
    || compareByCodePoint(a.to, b.to)
    || compareByCodePoint(a.type, b.type));

  const stats = summarize(nodes, edges, cross.dangling);
  const data = {
    version: WORKSPACE_GRAPH_VERSION,
    generatedAt: new Date().toISOString(),
    workspace: manifest.name,
    pockets,
    knowledge: {
      signature: knowledgeSig,
      builtAt: new Date().toISOString(),
      nodes: knowledge.nodes.length,
      edges: knowledgeEdges.length,
    },
    nodes,
    edges,
    stats,
  };
  const file = workspaceGraphPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, JSON.stringify(data, null, 2) + '\n');

  return {
    graph: { nodes, edges, stats },
    cacheStatus: rebuilt.length === manifest.pockets.length ? 'rebuilt' : 'partial',
    rebuiltPockets: rebuilt,
    stats,
    path: file,
  };
}

function laterDate(a, b) {
  if (a && b) return a > b ? a : b;
  return a || b || null;
}

function groupByKey(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

/** 轮次 Event：legacyId 是 `T<n>`。ADR / 需求 / 知识笔记也是 Event，但不是轮次。 */
function isTurnEvent(node) {
  return !!node && node.type === 'Event' && /^T\d+$/.test(String(node.legacyId || ''));
}

/** 规范层里按 legacy 类型取 Event（decision / requirement / turn / correction / K）。 */
function eventsOfLegacyType(nodes, legacyType) {
  return nodes.filter((node) => node.type === 'Event' && node.legacyType === legacyType);
}

/**
 * 每个口袋只取一个代表节点，再按字典序截断到 maxGroup。
 * 同一口袋内的重复由 consolidate 负责，工作区图只关心跨口袋连接。
 */
function pocketRepresentatives(group, limits) {
  const byPocket = new Map();
  for (const node of group.slice().sort((a, b) => compareByCodePoint(a.id, b.id))) {
    if (!node.pocket || byPocket.has(node.pocket)) continue;
    byPocket.set(node.pocket, node);
  }
  const nodes = [...byPocket.values()].sort((a, b) => compareByCodePoint(a.id, b.id));
  if (nodes.length > limits.maxGroup) {
    limits.truncated = true;
    return nodes.slice(0, limits.maxGroup);
  }
  return nodes;
}

function addPairEdges(out, group, type, basis, limits) {
  const nodes = pocketRepresentatives(group, limits);
  let added = 0;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (out.length >= limits.maxDerived) {
        limits.truncated = true;
        return added;
      }
      const a = nodes[i];
      const b = nodes[j];
      const from = a.id < b.id ? a : b;
      const to = a.id < b.id ? b : a;
      out.push({
        from: from.id,
        to: to.id,
        type,
        evidence: 'weak',
        basis,
        scope: 'cross',
        date: laterDate(from.date, to.date),
        source: 'derived',
        tId: null,
      });
      added += 1;
    }
  }
  return added;
}

function deriveNearEdges(nodes, edges, limits, stats, out) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const turns = new Map(nodes.filter((node) => isTurnEvent(node)).map((node) => [node.id, node]));
  const keysByTurn = new Map();

  const addKey = (turnId, key) => {
    if (!turnId || !key) return;
    if (!keysByTurn.has(turnId)) keysByTurn.set(turnId, new Set());
    keysByTurn.get(turnId).add(key);
  };

  // 只用强证据的 tag / file 关联；弱边不参与时间近邻。
  for (const edge of edges || []) {
    if (!edge || edge.evidence === 'weak') continue;
    if (edge.type !== 'tagged' && edge.type !== 'affects') continue;
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) continue;
    if (isTurnEvent(from) && (to.type === 'tag' || to.type === 'File')) {
      addKey(from.id, to.type + ':' + (to.type === 'tag' ? normalizeKey(to.rawId) : to.rawId));
    } else if (isTurnEvent(to) && (from.type === 'tag' || from.type === 'File')) {
      addKey(to.id, from.type + ':' + (from.type === 'tag' ? normalizeKey(from.rawId) : from.rawId));
    }
  }

  const byKey = new Map();
  for (const [turnId, keys] of keysByTurn) {
    for (const key of keys) {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(turnId);
    }
  }

  const seenPairs = new Set();
  for (const key of [...byKey.keys()].sort()) {
    const group = [...new Set(byKey.get(key))]
      .map((id) => turns.get(id))
      .filter((turn) => turn && turn.date)
      .sort((a, b) => compareByCodePoint(a.date, b.date) || compareByCodePoint(a.id, b.id));
    let perKey = 0;
    let stop = false;
    for (let i = 0; i < group.length && !stop; i++) {
      for (let j = i + 1; j < group.length; j++) {
        if (perKey >= limits.maxNearPerKey || stats.temporalNear >= limits.maxNearPairs
          || out.length >= limits.maxDerived) {
          limits.truncated = true;
          stop = true;
          break;
        }
        const a = group[i];
        const b = group[j];
        if (!a.pocket || !b.pocket || a.pocket === b.pocket) continue;
        const diff = daysBetween(a.date, b.date);
        if (diff === null || diff > limits.nearDays) continue;
        const pairKey = a.id < b.id ? a.id + '\u0000' + b.id : b.id + '\u0000' + a.id;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        const from = a.id < b.id ? a : b;
        const to = a.id < b.id ? b : a;
        out.push({
          from: from.id,
          to: to.id,
          type: 'temporal-near',
          evidence: 'weak',
          basis: 'temporal-near',
          scope: 'cross',
          date: laterDate(a.date, b.date),
          source: 'derived',
          tId: null,
        });
        stats.temporalNear += 1;
        perKey += 1;
      }
    }
    if (stats.temporalNear >= limits.maxNearPairs || out.length >= limits.maxDerived) break;
  }
}

/**
 * 从已缓存/已构建的限定节点与边派生跨口袋边。
 *
 * 纯函数：不读文件、不写缓存。派生边全部是 weak，只有调用方显式开启对应
 * group 时才参与 BFS；同一 key 只取字典序前 MAX_GROUP 个口袋，near 另有两级上限。
 *
 * @param {object[]} nodes
 * @param {object[]} edges
 * @param {object} [options]
 * @param {string[]} [options.groups] duplicate / shared-file / tag / near
 * @param {number} [options.nearDays=7]
 * @returns {{edges: object[], stats: object}}
 */
function deriveWorkspaceEdges(nodes, edges, options = {}) {
  const groups = new Set((options.groups || []).filter((group) => GRAPH_EDGE_GROUPS.includes(group)));
  const limits = {
    maxGroup: MAX_GROUP,
    nearDays: Number.isInteger(options.nearDays) && options.nearDays > 0 ? options.nearDays : 7,
    maxNearPerKey: MAX_NEAR_PER_KEY,
    maxNearPairs: MAX_NEAR_PAIRS,
    maxDerived: MAX_DERIVED_EDGES,
    truncated: false,
  };
  const out = [];
  const stats = {
    duplicateAdr: 0,
    duplicateReq: 0,
    duplicatePref: 0,
    sharedFile: 0,
    sameTag: 0,
    temporalNear: 0,
    total: 0,
    truncated: false,
  };

  if (groups.has('duplicate')) {
    // ADR / 需求在 v4 里都是 Event，靠 `legacyType` 区分 —— 不能再用 node.type 判断。
    const adrs = groupByKey(eventsOfLegacyType(nodes, 'decision'),
      (node) => normalizeKey(node.label));
    for (const key of [...adrs.keys()].sort()) {
      stats.duplicateAdr += addPairEdges(out, adrs.get(key), 'duplicate-adr', 'duplicate-title', limits);
    }
    const reqs = groupByKey(eventsOfLegacyType(nodes, 'requirement'),
      (node) => normalizeKey(node.label));
    for (const key of [...reqs.keys()].sort()) {
      stats.duplicateReq += addPairEdges(out, reqs.get(key), 'duplicate-req', 'duplicate-text', limits);
    }
    const prefs = groupByKey(nodes.filter((node) => node.type === 'pref'),
      (node) => node.prefKey + '\u0000' + node.prefValue);
    for (const key of [...prefs.keys()].sort()) {
      stats.duplicatePref += addPairEdges(out, prefs.get(key), 'duplicate-pref', 'duplicate-pref', limits);
    }
  }

  if (groups.has('shared-file')) {
    const files = groupByKey(nodes.filter((node) => node.type === 'File'),
      (node) => node.rawId);
    for (const key of [...files.keys()].sort()) {
      stats.sharedFile += addPairEdges(out, files.get(key), 'shared-file', 'shared-file', limits);
    }
  }

  if (groups.has('tag')) {
    const tags = groupByKey(nodes.filter((node) => node.type === 'tag'),
      (node) => normalizeKey(node.rawId));
    for (const key of [...tags.keys()].sort()) {
      stats.sameTag += addPairEdges(out, tags.get(key), 'same-tag', 'same-tag', limits);
    }
  }

  if (groups.has('near')) deriveNearEdges(nodes, edges, limits, stats, out);

  stats.total = out.length;
  stats.truncated = limits.truncated;
  return { edges: out, stats };
}

function expandWorkspaceGraph(graph, seeds, depth, options = {}) {
  const groups = (options.groups || []).filter((group) => GRAPH_EDGE_GROUPS.includes(group));
  const baseTypes = options.resultTypes || DEFAULT_CANONICAL_RESULT_TYPES;
  if (groups.length === 0) {
    return expandByDate(graph, seeds, depth, Object.assign({}, options, { resultTypes: baseTypes }));
  }

  const derived = deriveWorkspaceEdges(graph.nodes, graph.edges, {
    groups,
    nearDays: options.nearDays,
  });
  const weakTypes = new Set();
  const extraTypes = new Set();
  for (const group of groups) {
    for (const type of EDGE_TYPES_BY_GROUP[group] || []) weakTypes.add(type);
    for (const type of BRIDGE_TYPES_BY_GROUP[group] || []) extraTypes.add(type);
  }
  const resultTypes = [...new Set(baseTypes.concat([...extraTypes]))];
  const crossOnlyTypes = [...new Set((options.crossOnlyTypes || []).concat([...extraTypes]))];

  const result = expandByDate(
    { nodes: graph.nodes, edges: graph.edges.concat(derived.edges) },
    seeds,
    depth,
    Object.assign({}, options, {
      includeWeak: true,
      includeEdge: (edge) => edge.evidence !== 'weak' || weakTypes.has(edge.type),
      resultTypes,
      crossOnlyTypes,
    })
  );
  result.derivedEdges = derived.edges.length;
  result.derivedStats = derived.stats;
  result.derivedList = derived.edges;
  return result;
}

/**
 * 图里到底用哪种 id 形态？
 *
 *   legacy：`pocket:T1` / `pocket:adr:ADR-1` / `pocket:req:R1`
 *   v4    ：`pocket:event:T1` / `pocket:event:adr:ADR-1` / `pocket:event:req:R1`
 *
 * 同一个 raw id（`T1` / `adr:ADR-1` / `req:R1` / `file:src/a.js`）在两种形态下都能落到
 * 同一个节点上，所以种子**不许自己拼 id**，必须问图。拼错的后果是静默的：`--expand`
 * 拿到一个不存在的 id，不报错，只是空 —— 这正是收编里最容易漏掉的失败模式。
 */
function nodeIdLookup(graph) {
  const exact = new Set();
  const alias = new Map();
  for (const node of (graph && graph.nodes) || []) {
    if (!node || !node.id) continue;
    exact.add(node.id);
    const sep = String(node.id).indexOf(':');
    const pocket = node.pocket || String(node.id).slice(0, sep);
    const bare = String(node.id).slice(sep + 1);
    if (node.rawId) alias.set(pocket + '|' + node.rawId, node.id);
    if (node.legacyId) alias.set(pocket + '|' + node.legacyId, node.id);
    // v4 的限定 id 去掉 `event:` 就是 legacy 的 raw id，反向也登记一份。
    if (bare.indexOf('event:') === 0) alias.set(pocket + '|' + bare.slice(6), node.id);
  }
  return { exact, alias };
}

/** 把 raw id 解析成图里的节点 id；图里没有这个节点就退回 legacy 形态（查不到等于空，不会错指）。 */
function resolveSeedId(lookup, pocket, raw) {
  const qualified = pocket + ':' + raw;
  if (lookup.exact.has(qualified)) return qualified;
  const hit = lookup.alias.get(pocket + '|' + raw);
  return hit || qualified;
}

function seedIdsFromSearch(rows, graph) {
  const lookup = nodeIdLookup(graph);
  const ids = [];
  for (const row of rows || []) {
    if (!row || !row.pocket || !row.id) continue;
    if (row.type === 'T' || row.type === 'FIX') ids.push(resolveSeedId(lookup, row.pocket, row.id));
    else if (row.type === 'ADR') ids.push(resolveSeedId(lookup, row.pocket, 'adr:' + row.id));
    else if (row.type === 'R') ids.push(resolveSeedId(lookup, row.pocket, 'req:' + row.id));
    else if (row.type === 'K') ids.push('kb:' + row.id);
  }
  return ids;
}

function seedIdsFromStatus(status, graph) {
  const lookup = nodeIdLookup(graph);
  const ids = [];
  for (const pocket of (status && status.pockets) || []) {
    if (!pocket.ok) continue;
    for (const turn of pocket.recent || []) ids.push(resolveSeedId(lookup, pocket.name, 'T' + turn.id));
    for (const req of pocket.openRequirementTexts || []) ids.push(resolveSeedId(lookup, pocket.name, 'req:R' + req.id));
    for (const adr of pocket.adrTitles || []) ids.push(resolveSeedId(lookup, pocket.name, 'adr:ADR-' + adr.id));
  }
  return ids;
}

/**
 * `--as-of`：日期原样返回；`pocket:Tn` 与 `pocket:event:Tn` 都认（收编后 id 会变成后者），
 * 用该轮 WHEN 解析；其余形态报错。
 */
function resolveAsOfDate(root, value) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;

  const match = /^([a-z][a-z0-9_-]*):(?:event:)?T(\d+)$/i.exec(text);
  if (!match) {
    throw new Error('--as-of must be YYYY-MM-DD or pocket:Tn (got ' + text + ')');
  }

  const manifest = readManifest(root);
  const name = match[1].toLowerCase();
  const entry = manifest.pockets.find((pocket) => pocket.name.toLowerCase() === name);
  if (!entry) {
    throw new Error('--as-of: unknown pocket "' + match[1] + '"');
  }
  const resolved = resolvePocket(root, entry);
  if (!resolved.exists) {
    throw new Error('--as-of: pocket "' + entry.name + '" has no ContextPocket/log.md');
  }
  const data = parseLogAll(resolved.pocketDir);
  const tId = Number(match[2]);
  const block = data.blocks.find((item) => item.id === tId);
  if (!block) {
    throw new Error('--as-of: ' + entry.name + ':T' + tId + ' not found');
  }
  const date = whenDate(block);
  if (!date) {
    throw new Error('--as-of ' + entry.name + ':T' + tId
      + ': that turn has no WHEN date; pass a date instead');
  }
  return date;
}

/**
 * 只读 schema 描述：给 Agent 一个不用猜的入口。
 * 不构建缓存、不写盘；缓存存在时附带其上声明的版本与实测类型计数。
 */
function describeSchema(root) {
  const manifest = readManifest(root);
  const file = workspaceGraphPath(root);
  const info = {
    ok: true,
    schema: WORKSPACE_GRAPH_VERSION,
    version: WORKSPACE_GRAPH_VERSION,
    collected: false,
    migrated: true,
    note: 'The workspace graph cache declares workspace-graph/v5 and is the node-graph/v4 projection '
      + 'plus an explicit annotation layer. Canonical nodes (Event / Claim / Evidence / File) and '
      + 'canonical edges (affects / supports / ...) are what a graphRoot would cover; annotation '
      + 'nodes (tag / pref / K) and annotation edges (tagged / updated-in / x-ref / derived-from / '
      + 'derived-*) are retrieval structure, not assertions, and are NOT part of canonical bytes. '
      + 'Cross-pocket refs may only point at Event or File (never Claim: its id is a content hash). '
      + 'This command writes nothing.',
    layers: {
      canonical: { nodes: CANONICAL_NODE_TYPES.slice(), edges: CANONICAL_EDGE_TYPES.slice(), graphRoot: true },
      annotation: {
        nodes: ANNOTATION_NODE_TYPES.slice(),
        edges: ANNOTATION_EDGE_TYPES.slice().concat([
          'duplicate-adr', 'duplicate-req', 'duplicate-pref',
          'shared-file', 'same-tag', 'temporal-near',
        ]),
        graphRoot: false,
      },
    },
    vocabulary: {
      nodes: SCHEMA_NODE_TYPES.slice(),
      edges: SCHEMA_EDGE_TYPES.slice(),
      scopes: ['intra', 'cross'],
      cacheFile: WORKSPACE_GRAPH_FILE,
    },
    pockets: (manifest.pockets || []).map((pocket) => pocket.name),
    cache: {
      file: WORKSPACE_GRAPH_FILE,
      path: file,
      exists: fs.existsSync(file),
    },
  };

  if (info.cache.exists) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      info.cache.version = data.version;
      info.cache.generatedAt = data.generatedAt;
      info.cache.workspace = data.workspace;
      info.cache.nodes = Array.isArray(data.nodes) ? data.nodes.length : 0;
      info.cache.edges = Array.isArray(data.edges) ? data.edges.length : 0;
      info.cache.stale = data.version !== WORKSPACE_GRAPH_VERSION;
      if (data.stats) {
        info.cache.byNodeType = data.stats.byType || {};
        info.cache.byEdgeType = data.stats.byEdgeType || {};
      }
    } catch (error) {
      info.cache.parseError = error.message;
    }
  }

  return info;
}

/**
 * 工作区级 store 只读盘面：每个口袋一行，不构建、不写盘。
 * missing 只是"还没建缓存"，不算失败；corrupt / inconsistent / tampered 才是。
 * --deep 逐口袋跑 verifyStore 的深校验（叶重算 + 与现场派生比对根），成本最高。
 */
function storeStatus(root, options = {}) {
  const manifest = readManifest(root);
  const bridge = require('./graph-store-bridge');
  const rows = [];
  const summary = { pockets: 0, fresh: 0, stale: 0, missing: 0, corrupt: 0, inconsistent: 0, tampered: 0 };

  for (const entry of manifest.pockets || []) {
    const row = { name: entry.name, path: entry.path };
    const resolved = resolvePocket(root, entry);
    if (!resolved.exists) {
      row.status = 'missing';
      row.reason = 'pocket has no ContextPocket/log.md';
      rows.push(row);
      summary.pockets += 1;
      summary.missing += 1;
      continue;
    }

    const read = bridge.readStore(resolved.pocketDir);
    row.status = read.status;
    row.store = path.relative(root, bridge.storeDir(resolved.pocketDir));
    if (read.status === 'fresh') {
      row.nodes = read.stats.nodes;
      row.edges = read.stats.edges;
      row.graphRoot = read.manifest.graphRoot;
      row.leafCount = read.manifest.leafCount;
      if (read.manifest.git) row.gitHead = String(read.manifest.git.head || '').slice(0, 12) || null;
    } else if (read.status === 'stale') {
      row.reason = read.reason;
    } else if (read.status === 'corrupt') {
      row.issues = read.issues;
    }

    if (options.deep) {
      const verified = bridge.verifyStore(resolved.pocketDir, { deep: true });
      row.deep = { ok: verified.ok, status: verified.status };
      if (verified.issues) row.deep.issues = verified.issues;
      if (verified.reason) row.deep.reason = verified.reason;
      if (verified.freshGraphRoot) row.deep.freshGraphRoot = verified.freshGraphRoot;
      if (!verified.ok) row.status = verified.status;
    }

    rows.push(row);
    summary.pockets += 1;
    summary[row.status] = (summary[row.status] || 0) + 1;
  }

  const fatal = new Set(['corrupt', 'inconsistent', 'tampered']);
  const ok = rows.every((row) => !fatal.has(row.status));
  return { ok, action: 'graph', deep: !!options.deep, summary, pockets: rows };
}

// ============================================================
// B2 跨口袋重叠报告（只读，检索辅助，不入图）
// ============================================================

const MINHASH_SIZE = 128;
const MINHASH_SEEDS = (() => {
  let state = 0x9e3779b9 >>> 0;
  const seeds = [];
  for (let i = 0; i < MINHASH_SIZE; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    seeds.push(state);
  }
  return seeds;
})();

function fnv1a32(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function mix32(value) {
  let x = value >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/** 归一化后按码点取 3-gram；不足 3 个码点时整串算一个 shingle。 */
function overlapShingles(text) {
  const normalized = String(text === undefined || text === null ? '' : text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, ' ');
  const chars = Array.from(normalized.replace(/ /g, ''));
  const shingles = new Set();
  if (chars.length === 0) return shingles;
  if (chars.length <= 3) {
    shingles.add(chars.join(''));
    return shingles;
  }
  for (let i = 0; i + 3 <= chars.length; i++) shingles.add(chars.slice(i, i + 3).join(''));
  return shingles;
}

function minhashSignature(shingles) {
  const signature = new Array(MINHASH_SIZE).fill(0xffffffff);
  for (const shingle of shingles) {
    const base = fnv1a32(shingle);
    for (let i = 0; i < MINHASH_SIZE; i++) {
      const value = mix32(base ^ MINHASH_SEEDS[i]);
      if (value < signature[i]) signature[i] = value;
    }
  }
  return signature;
}

function minhashSimilarity(left, right) {
  let same = 0;
  for (let i = 0; i < MINHASH_SIZE; i++) if (left[i] === right[i]) same++;
  return same / MINHASH_SIZE;
}

function jaccardSimilarity(left, right) {
  const small = left.size <= right.size ? left : right;
  const large = left.size <= right.size ? right : left;
  if (small.size === 0) return 0;
  let overlap = 0;
  for (const item of small) if (large.has(item)) overlap++;
  return overlap / (small.size + large.size - overlap);
}

/** 断言节点：Claim + 没有对应 Claim 的 decision 类 Event。
 *  requirement 的 Event 与 Claim 同文；decision 有 Claim 时不再重复计一次。 */
function assertionNodesOf(graph) {
  const claimNodes = new Set();
  for (const node of graph.nodes || []) {
    const provenance = node.provenance || {};
    if (node.type === 'Claim' && provenance.node) claimNodes.add(String(provenance.node));
  }
  const out = [];
  for (const node of graph.nodes || []) {
    const provenance = node.provenance || {};
    if (node.type === 'Claim') out.push(node);
    else if (node.type === 'Event' && provenance.legacyType === 'decision'
      && !claimNodes.has(String(node.legacyId))) out.push(node);
  }
  return out;
}

function blockBodyOf(text, sourceName, key, cache) {
  if (!key || text === undefined) return '';
  let inventory = cache.get(sourceName);
  if (!inventory) {
    inventory = inventoryOfSource(sourceName, text);
    cache.set(sourceName, inventory);
  }
  const block = inventory.blocks.find((item) => item.key === key);
  if (!block) return '';
  const lines = String(text).split('\n');
  return lines.slice(block.startLine, block.endLine).join('\n').replace(/\r/g, '').trim();
}

/** label + 源块正文：只有标题时 MinHash 几乎无信息，正文才能撑起阈值。 */
function assertionText(node, sources, cache) {
  const label = String(node.label === undefined || node.label === null ? '' : node.label).trim();
  const provenance = node.provenance || {};
  let source = null;
  let key = null;
  if (provenance.kind === 'requirement' && provenance.node) {
    source = 'requirements.md';
    key = String(provenance.node).replace(/^req:/, '');
  } else if (provenance.kind === 'decision' && provenance.node) {
    source = 'decisions.md';
    key = String(provenance.node).replace(/^adr:/, '');
  } else if (provenance.legacyType === 'requirement') {
    source = 'requirements.md';
    key = String(node.legacyId || '').replace(/^req:/, '');
  } else if (provenance.legacyType === 'decision') {
    source = 'decisions.md';
    key = String(node.legacyId || '').replace(/^adr:/, '');
  }
  const body = source && sources[source] !== undefined
    ? blockBodyOf(sources[source], source, key, cache)
    : '';
  return body ? label + '\n' + body : label;
}

/**
 * 跨口袋重叠报告。只读：现场派生每个口袋的图，不读也不写 assets/graph/。
 * 候选由 MinHash（128 置换，3-gram）给出，再做一次精确 Jaccard 复核；
 * 结论只是"当前快照下这两条断言像"，没有稳定引用，也不构成证据。
 */
function overlapReport(root, options = {}) {
  const manifest = readManifest(root);
  const bridge = require('./graph-store-bridge');
  const rawThreshold = Number(options.minSimilarity);
  const threshold = Number.isFinite(rawThreshold) && rawThreshold >= 0 && rawThreshold <= 1
    ? rawThreshold
    : 0.85;
  const rawLimit = options.limit === undefined || options.limit === null ? 20 : Number(options.limit);
  const limit = Number.isFinite(rawLimit) ? Math.max(0, Math.floor(rawLimit)) : 20;

  const pockets = [];
  const skipped = [];
  for (const entry of manifest.pockets || []) {
    const resolved = resolvePocket(root, entry);
    if (!resolved.exists) {
      skipped.push({ name: entry.name, reason: 'pocket has no ContextPocket/log.md' });
      continue;
    }
    try {
      const built = bridge.buildStore(resolved.pocketDir);
      const sources = bridge.readSources(resolved.pocketDir);
      const cache = new Map();
      const nodes = assertionNodesOf(built.graph)
        .map((node) => {
          const shingles = overlapShingles(assertionText(node, sources, cache));
          return {
            id: node.id,
            type: node.type,
            label: String(node.label === undefined || node.label === null ? '' : node.label),
            shingles: shingles,
            signature: minhashSignature(shingles),
          };
        })
        .filter((node) => node.shingles.size > 0)
        .sort((a, b) => compareByCodePoint(a.id, b.id));
      pockets.push({ name: entry.name, nodes: nodes });
    } catch (error) {
      skipped.push({ name: entry.name, reason: error.message });
    }
  }

  const candidates = [];
  for (let i = 0; i < pockets.length; i++) {
    for (let j = i + 1; j < pockets.length; j++) {
      let left = pockets[i];
      let right = pockets[j];
      if (compareByCodePoint(left.name, right.name) > 0) {
        const swap = left;
        left = right;
        right = swap;
      }
      for (const a of left.nodes) {
        for (const b of right.nodes) {
          const minhash = minhashSimilarity(a.signature, b.signature);
          if (minhash < threshold) continue;
          const jaccard = jaccardSimilarity(a.shingles, b.shingles);
          candidates.push({
            a: left.name,
            b: right.name,
            idA: a.id,
            idB: b.id,
            typeA: a.type,
            typeB: b.type,
            labelA: a.label,
            labelB: b.label,
            minhash: Number(minhash.toFixed(4)),
            jaccard: Number(jaccard.toFixed(4)),
            confirmed: jaccard >= threshold,
          });
        }
      }
    }
  }

  const total = candidates.length;
  candidates.sort((x, y) => (y.jaccard - x.jaccard)
    || compareByCodePoint(x.a, y.a) || compareByCodePoint(x.b, y.b)
    || compareByCodePoint(x.idA, y.idA) || compareByCodePoint(x.idB, y.idB));
  const shown = (limit > 0 ? candidates.slice(0, limit) : candidates).slice().sort((x, y) => compareByCodePoint(x.a, y.a)
    || compareByCodePoint(x.b, y.b)
    || compareByCodePoint(x.idA, y.idA)
    || compareByCodePoint(x.idB, y.idB));

  return {
    ok: skipped.length === 0,
    action: 'overlap',
    threshold: threshold,
    limit: limit,
    minhashSize: MINHASH_SIZE,
    pockets: pockets.map((pocket) => ({ name: pocket.name, assertions: pocket.nodes.length })),
    skipped: skipped,
    pairs: shown,
    total: total,
    truncated: limit > 0 && total > limit,
    note: 'retrieval aid only; candidates are not evidence and never enter context --expand',
  };
}

module.exports = {
  WORKSPACE_GRAPH_VERSION,
  WORKSPACE_GRAPH_FILE,
  WORKSPACE_GRAPH_SOURCE_FILES,
  GRAPH_EDGE_GROUPS,
  MAX_GROUP,
  workspaceGraphPath,
  pocketSignature,
  readWorkspaceGraph,
  inspectWorkspaceGraph,
  ensureWorkspaceGraph,
  deriveWorkspaceEdges,
  expandWorkspaceGraph,
  describeSchema,
  storeStatus,
  overlapReport,
  seedIdsFromSearch,
  seedIdsFromStatus,
  resolveAsOfDate,
  knowledgeSourceNodeId,
};
