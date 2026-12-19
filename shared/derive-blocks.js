'use strict';

/**
 * ContextPocket — derive 块契约（3.8 第 5 步）
 *
 * 这个模块把「一次派生里哪些记录由哪个块负责」变成可计算、可序列化的事实。
 * 它只做两件事：
 *
 *   1. blocksOf(sources, name)
 *      把一个源切成块，返回 [{ key, hash }]。key 是稳定块标识（T100 / ADR-3 /
 *      R12 / K5 / T100-fix），'' 保留给「整文件」兜底，永不出现在这里。
 *      hash 只覆盖块自己的字节，块与块之间的分隔行（SESSION、状态标题之外的
 *      空行）不进任何块 —— 在中间插一块，后面各块的 hash 不变。
 *
 *   2. attribute(sources, graph)
 *      从**派生结果**反推每个块实际影响的 nodeIds / edgeIds，返回完整的
 *      units 表：每个源（含没有块的源）都有 '' 单元，每个块都有单元（哪怕
 *      影响集合为空）。单元语义是「影响集合」而不是「产出集合」：
 *
 *        - 直接归属：节点/边由哪个块的内容决定；
 *        - 跨块 Corrects / Supersedes 闭包：A 更正 B 时，B 的 Claim 与
 *          边（validTo、血缘）会跟着 A 变，所以 B 的这些 id 记在 A 的单元里；
 *        - 存在性闭包：一条边的端点若不是这条边的来源块产出的（knowledge
 *          的 derived-from 指向 T、code-map 的 last-changed 指向 T、
 *          requirement 的 opened-in 指向 T），端点块也要记这条边 —— 端点
 *          出现/消失时这条边才会出现/消失。
 *
 * 三条硬规则：
 *
 *   - **纯函数**：不读盘、不写盘、不看时钟。同样的 sources + graph 永远得到
 *     同样的 units（顺序也固定）。
 *   - **完整**：graph 里每个节点、每条边至少被一个单元认领。没认领的记录在
 *     装配时会被拒绝（E_STORE_UNITS），不允许「悄悄漏掉」。
 *   - **退化安全**：没有块概念的源只有一个 '' 单元，影响集合 = 该源产出的
 *     全部记录，与 v1 的源粒度字节一致。
 *
 * 与 store 的接口：derive.blocks 直接用 blocksOf；derive 结果里的 `units`
 * 是**全表**（覆盖所有源），store 用它整表替换 deps，这样增量与全量的依赖表
 * 不需要「补丁式相等」，而是「同一个纯函数算出来的同一张表」。
 */

const crypto = require('crypto');
const { parseLogText, toPlausibleId } = require('./parser');
const { parseKnowledgeText } = require('./knowledge-core');

const BLOCK_SCHEMA = 'derive-blocks/v1';

const LOG_SOURCES = ['log.md', 'log-archive.md'];
const DECISIONS_SOURCE = 'decisions.md';
const REQUIREMENTS_SOURCE = 'requirements.md';
const KNOWLEDGE_SOURCE = 'knowledge.md';

// ============================================================
// 小工具
// ============================================================

function sha256Text(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 块的 hash 只覆盖块自己的字节；尾部空白（块与块之间的空行）不算内容。 */
function trimBlockText(text) {
  return String(text).replace(/\s+$/, '');
}

function splitLines(text) {
  return String(text).split('\n');
}

/** `log.md#T100` / `decisions.md` / null → 文件名。 */
function fileOf(source) {
  if (typeof source !== 'string' || source === '') return null;
  const hash = source.indexOf('#');
  return hash === -1 ? source : source.slice(0, hash);
}

function wholeHome(source) {
  return { source: source, key: '' };
}

function dedupeHomes(homes) {
  const seen = new Set();
  const out = [];
  for (const home of homes || []) {
    if (!home || !home.source) continue;
    const token = home.source + '\u0000' + home.key;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(home);
  }
  return out;
}

// ============================================================
// 块清单
// ============================================================

/**
 * 按行扫描一个源，返回 { blocks, byId, wholeHash }。
 *
 * blocks: [{ key, hash, id, startLine, endLine, prefix? }]
 * byId:   Map<'turn:100'|'fix:100'|'adr:ADR-3'|'req:R2'|'k:K5', key>
 *         —— 出现重复 id 时该 id 不进 byId（归属退回整文件，宁慢勿错）。
 */
function inventoryOfSource(name, text) {
  const content = String(text === undefined || text === null ? '' : text);
  const wholeHash = sha256Text(content);
  const inv = {
    source: name,
    wholeHash: wholeHash,
    blocks: [],
    byId: new Map(),
  };
  let spec = null;
  if (LOG_SOURCES.indexOf(name) !== -1) spec = logSpec(content);
  else if (name === DECISIONS_SOURCE) spec = decisionsSpec(content);
  else if (name === REQUIREMENTS_SOURCE) spec = requirementsSpec(content);
  else if (name === KNOWLEDGE_SOURCE) spec = knowledgeSpec(content);
  if (!spec) return inv;

  const seenKeys = new Set();
  const duplicateIds = new Set();
  for (const item of spec) {
    const key = uniqueKey(item.base, seenKeys);
    inv.blocks.push({
      key: key,
      hash: item.hash,
      id: item.id,
      startLine: item.startLine,
      endLine: item.endLine,
    });
    if (inv.byId.has(item.id)) duplicateIds.add(item.id);
    inv.byId.set(item.id, key);
  }
  for (const id of duplicateIds) inv.byId.delete(id);
  return inv;
}

function uniqueKey(base, seen) {
  if (!seen.has(base)) {
    seen.add(base);
    return base;
  }
  let n = 2;
  while (seen.has(base + '#' + n)) n += 1;
  const key = base + '#' + n;
  seen.add(key);
  return key;
}

/**
 * log.md / log-archive.md：块边界直接复用 `parseLogText` 的 startLine。
 *
 * 这样畸形编号（比如 T999999999999）的 key 与派生侧看到的 id 完全一致，
 * 不靠第二套正则猜。块文本 = 本块标题行到下一块标题行之前。
 */
function logSpec(content) {
  const parsed = parseLogText(content);
  const lines = splitLines(content);
  const marks = [];
  for (const block of parsed.blocks) {
    marks.push({
      startLine: block.startLine,
      base: 'T' + block.id,
      id: 'turn:' + block.id,
    });
  }
  for (const fix of parsed.fixBlocks) {
    marks.push({
      startLine: fix.startLine,
      base: 'T' + fix.targetId + '-fix',
      id: 'fix:' + fix.targetId,
    });
  }
  marks.sort((a, b) => a.startLine - b.startLine);
  return marks.map((mark, index) => {
    const endLine = index + 1 < marks.length ? marks[index + 1].startLine : lines.length;
    return {
      startLine: mark.startLine,
      endLine: endLine,
      base: mark.base,
      id: mark.id,
      hash: sha256Text(trimBlockText(lines.slice(mark.startLine, endLine).join('\n'))),
    };
  });
}

/**
 * decisions.md：按 `## ADR-<n> · …` 切块。
 * 只要有标题看起像 ADR 但不是规范形态，就整文件退化 —— 认不出就不假装能切。
 */
function decisionsSpec(content) {
  const lines = splitLines(content);
  const marks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!/^##\s+ADR-/.test(trimmed)) continue;
    const match = /^##\s+ADR-(\d+)\s*·\s*(.+?)\s*·\s*T(\d+)\s*$/.exec(trimmed);
    if (!match || toPlausibleId(match[1]) === null) return null;
    marks.push({ startLine: i, base: 'ADR-' + match[1], id: 'adr:ADR-' + match[1] });
  }
  return marks.map((mark, index) => {
    const endLine = index + 1 < marks.length ? marks[index + 1].startLine : lines.length;
    return {
      startLine: mark.startLine,
      endLine: endLine,
      base: mark.base,
      id: mark.id,
      hash: sha256Text(trimBlockText(lines.slice(mark.startLine, endLine).join('\n'))),
    };
  });
}

/**
 * requirements.md：一条需求一个块。
 *
 * 需求的 status 来自它所在的 `## Open / ## Done / ## Cancelled` 标题 —— 那是
 * 块外的字节。把标题文本并进 hash，条目在状态间搬家时 hash 才会变；否则
 * 「Open 移到 Done」会被误判成没改。
 */
function requirementsSpec(content) {
  const lines = splitLines(content);
  const marks = [];
  let statusLine = null;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('## ')) {
      // 与 parseRequirements 一致：认不出的状态标题不改变当前状态。
      const name = trimmed.slice(3).trim();
      if (name === 'Open' || name === 'Done' || name === 'Cancelled') statusLine = trimmed;
      continue;
    }
    if (!/^-\s*\[[ x]\]/.test(trimmed)) continue;
    // 与 parseRequirements 同一条正则；解析不了的条目派生侧也看不见，不切块。
    const match = /^-\s*\[([ x])\]\s*(?:(❓)\s*)?R(\d+)\s+(.+?)\s*(?:\[([^\]]+)\])?\s*\((opened|cancelled)\s+T(\d+)(?:,\s*(?:completed|cancelled)\s+T(\d+))?\)\s*(?:·\s*impl:\s*(.+))?$/.exec(trimmed);
    if (!match || statusLine === null || toPlausibleId(match[3]) === null) continue;
    marks.push({
      startLine: i,
      endLine: i + 1,
      base: 'R' + match[3],
      id: 'req:R' + match[3],
      hash: sha256Text(statusLine + '\n' + trimmed),
    });
  }
  return marks;
}

/** knowledge.md：一条笔记一个块；解析器认不出的 id 不切块（退回整文件）。 */
function knowledgeSpec(content) {
  const parsed = parseKnowledgeText(content);
  const bad = new Set();
  for (const issue of parsed.issues) {
    if (issue && issue.id && issue.problem === 'duplicate knowledge id') bad.add(String(issue.id));
  }
  const lines = splitLines(content);
  const marks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^##\s+(K-?\d+)\s*·\s*(.+?)\s*$/.exec(lines[i]);
    if (!match) continue;
    const id = match[1];
    if (bad.has(id)) return null;
    const number = id.replace(/^K/, '');
    if (!/^-?\d+$/.test(number) || Number(number) === 0) return null;
    marks.push({
      startLine: i,
      base: id,
      id: 'k:' + id,
      hash: null,
    });
  }
  // 用解析结果的 topic 校验块完整性：解析器漏掉的笔记，整文件退化。
  if (marks.length !== parsed.notes.length) return null;
  return marks.map((mark, index) => {
    const endLine = index + 1 < marks.length ? marks[index + 1].startLine : lines.length;
    return {
      startLine: mark.startLine,
      endLine: endLine,
      base: mark.base,
      id: mark.id,
      hash: sha256Text(trimBlockText(lines.slice(mark.startLine, endLine).join('\n'))),
    };
  });
}

/** 所有源的块清单。按源名排序，保证纯函数的输出顺序固定。 */
function inventoryOf(sources) {
  const all = new Map();
  for (const name of Object.keys(sources || {}).sort(compareText)) {
    all.set(name, inventoryOfSource(name, sources[name]));
  }
  return all;
}

/**
 * 公开契约：derive.blocks(sources, name) → [{ key, hash }]
 * 只返回块，不返回 ''（'' 由 store 用整文件 hash 补）。
 */
function blocksOf(sources, name) {
  const inv = inventoryOfSource(name, (sources || {})[name]);
  return inv.blocks.map((block) => ({ key: block.key, hash: block.hash }));
}

// ============================================================
// 归属
// ============================================================

/** 'T100' / 'T100-fix' / 'adr:ADR-3' / 'req:R2' / 'k:K5' → { source, key } */
function makeIdLocator(inventory) {
  const byId = new Map();
  const register = (kindId, home, overwrite) => {
    if (overwrite || !byId.has(kindId)) byId.set(kindId, home);
  };
  // 归档先登记、live 后覆盖：mergeLogs 的规则是 live 赢。
  for (const name of LOG_SOURCES.slice().reverse()) {
    const inv = inventory.get(name);
    if (!inv) continue;
    for (const [kindId, key] of inv.byId) {
      if (kindId.startsWith('turn:') || kindId.startsWith('fix:')) {
        register(kindId, { source: name, key: key }, name === 'log.md');
      }
    }
  }
  for (const [name, inv] of inventory) {
    if (LOG_SOURCES.indexOf(name) !== -1) continue;
    for (const [kindId, key] of inv.byId) {
      register(kindId, { source: name, key: key }, false);
    }
  }
  return (rawId) => {
    const id = String(rawId === undefined || rawId === null ? '' : rawId);
    let kindId = null;
    if (/^T\d+$/.test(id)) kindId = 'turn:' + id.slice(1);
    else if (/^T\d+-fix$/.test(id)) kindId = 'fix:' + id.slice(1, -4);
    else if (/^adr:ADR-\d+$/i.test(id)) kindId = 'adr:ADR-' + id.replace(/^adr:ADR-/i, '');
    else if (/^req:R\d+$/i.test(id)) kindId = 'req:R' + id.slice(5);
    else if (/^k:K-?\d+$/i.test(id)) kindId = 'k:' + id.slice(2);
    return kindId ? byId.get(kindId) || null : null;
  };
}

const ANCHOR_SOURCES = {
  adr: DECISIONS_SOURCE,
  req: REQUIREMENTS_SOURCE,
  k: KNOWLEDGE_SOURCE,
};

/**
 * 块切分退化时的兜底归属。
 *
 * `decisions.md` / `requirements.md` / `knowledge.md` 只要出现一个认不出的标题就
 * 整文件退化（blocks 为空）。这时文件里的事件节点没有块可认领，但**整文件**这个
 * 单元确实拥有它们 —— 不能算「未归属」，否则带模板示例标题的口袋连 graph rebuild
 * 都跑不动。只有该源确实退化（有内容、零块）时才兜底；文件有块但 id 对不上，
 * 仍然按未归属报错，不掩盖真问题。
 */
function degradedHome(anchor, inventory, sources) {
  const id = String(anchor || '');
  let names = null;
  if (/^T\d+(-fix)?$/.test(id)) names = LOG_SOURCES;
  else if (/^adr:ADR-\d+$/i.test(id)) names = [ANCHOR_SOURCES.adr];
  else if (/^req:R\d+$/i.test(id)) names = [ANCHOR_SOURCES.req];
  else if (/^k:K-?\d+$/i.test(id)) names = [ANCHOR_SOURCES.k];
  if (!names) return null;
  for (const name of names) {
    const inv = inventory.get(name);
    if (!inv || inv.blocks.length > 0) continue;
    if (sources[name] === undefined) continue;
    return wholeHome(name);
  }
  return null;
}

function nodeAnchorOf(node) {
  const provenance = node.provenance || {};
  const legacy = node.legacyId === undefined || node.legacyId === null ? '' : String(node.legacyId);
  if (legacy) return legacy;
  if (typeof provenance.node === 'string' && provenance.node) return provenance.node;
  return '';
}

/**
 * 从图反推归属。两遍：
 *   A. Event / Claim / Evidence / Rule —— 看 provenance 或 legacyId；
 *   B. File / Test / Workflow / Symbol / Commit —— 看「谁指向它」的边。
 */
function attribute(sources, graph) {
  const inventory = inventoryOf(sources);
  const locate = makeIdLocator(inventory);
  const units = new Map(); // source -> Map(key -> unit)

  const unitAt = (home) => {
    if (!home || !home.source) return null;
    let byKey = units.get(home.source);
    if (!byKey) {
      byKey = new Map();
      units.set(home.source, byKey);
    }
    let unit = byKey.get(home.key);
    if (!unit) {
      unit = {
        source: home.source,
        blockKey: home.key,
        blockHash: '',
        nodeIds: new Set(),
        edgeIds: new Set(),
      };
      byKey.set(home.key, unit);
    }
    return unit;
  };

  // 先把每个源、每个块都建成单元：没有记录的块也在表里，deps 的脏检查才稳定。
  for (const [name, inv] of inventory) {
    const whole = unitAt(wholeHome(name));
    whole.blockHash = inv.wholeHash;
    for (const block of inv.blocks) {
      unitAt({ source: name, key: block.key }).blockHash = block.hash;
    }
  }

  const nodes = graph.nodes || [];
  const edges = graph.edges || [];
  const homes = new Map(); // nodeId -> [{source,key}]
  const edgeKeyOf = (edge) => edge.from + '\u0000' + edge.type + '\u0000' + edge.to;

  // ---- A. 锚点节点 ----
  for (const node of nodes) {
    if (node.type === 'Evidence') {
      const provenance = node.provenance || {};
      if (provenance.kind === 'source-file') {
        const owner = fileOf(node.label || provenance.path || '');
        if (owner && sources[owner] !== undefined) homes.set(node.id, [wholeHome(owner)]);
        continue;
      }
      if (provenance.kind === 'git-snapshot') {
        homes.set(node.id, [wholeHome('__snapshot__')]);
        continue;
      }
    }
    const anchor = nodeAnchorOf(node);
    if (anchor) {
      const home = locate(anchor);
      if (home) homes.set(node.id, [home]);
      else {
        const degraded = degradedHome(anchor, inventory, sources);
        if (degraded) homes.set(node.id, [degraded]);
      }
    }
  }

  // ---- B. File / Test / Workflow / Symbol / Commit：由指向它的边决定 ----
  const graphProduced = new Set(['File', 'Test', 'Workflow', 'Symbol', 'Commit']);
  const producingEdgeTypes = new Set(['modifies', 'mentions', 'implements', 'declared', 'affects']);
  const nodeTypeOf = new Map();
  for (const node of nodes) nodeTypeOf.set(node.id, node.type);
  for (const edge of edges) {
    if (!producingEdgeTypes.has(edge.type)) continue;
    // 只认「事件声明了它」这一种形态；code-map 的 last-changed 也映射成
    // affects，但它的 from 是 File，方向相反，不能拿来扩归属。
    if (nodeTypeOf.get(edge.from) !== 'Event') continue;
    if (!graphProduced.has(nodeTypeOf.get(edge.to))) continue;
    const fromHomes = homes.get(edge.from);
    if (!fromHomes || fromHomes.length === 0) continue;
    const current = homes.get(edge.to) || [];
    homes.set(edge.to, dedupeHomes(current.concat(fromHomes)));
  }

  // ---- C. 还没归属的节点：按 node.source 退回整文件 ----
  for (const node of nodes) {
    const nodeHomes = homes.get(node.id) || [];
    if (nodeHomes.length > 0) {
      const unit = unitAt(nodeHomes[0]);
      if (unit) unit.nodeIds.add(node.id);
      continue;
    }
    const owner = fileOf(node.source);
    if (owner && sources[owner] !== undefined) {
      homes.set(node.id, [wholeHome(owner)]);
      unitAt(wholeHome(owner)).nodeIds.add(node.id);
      continue;
    }
    homes.set(node.id, []);
  }

  // ---- 边的来源块 ----
  const originOfEdge = (edge) => {
    const sourceFile = fileOf(edge.source);
    const provenance = edge.provenance || {};
    const fromHomes = (homes.get(edge.from) || []).filter((home) => home.source === sourceFile);
    const toHomes = (homes.get(edge.to) || []).filter((home) => home.source === sourceFile);
    if (sourceFile && inventory.has(sourceFile)) {
      // 文档型证据边（evidence:file:X --supports--> claim）的内容来自 claim。
      if (provenance.kind === 'source-document' && toHomes.length > 0) return toHomes[0];
      if (fromHomes.length > 0) return fromHomes[0];
      if (toHomes.length > 0) return toHomes[0];
      if (provenance.tId !== undefined && provenance.tId !== null) {
        const inv = inventory.get(sourceFile);
        const key = inv.byId.get('turn:' + provenance.tId);
        if (key) return { source: sourceFile, key: key };
      }
      return wholeHome(sourceFile);
    }
    if (sourceFile && sources[sourceFile] !== undefined) return wholeHome(sourceFile);
    if (fromHomes.length > 0) return fromHomes[0];
    if (toHomes.length > 0) return toHomes[0];
    return null;
  };

  for (const edge of edges) {
    const origin = originOfEdge(edge);
    const unit = unitAt(origin);
    if (unit) unit.edgeIds.add(edgeKeyOf(edge));
  }

  // ---- 存在性闭包：端点的「出现/消失」决定边是否存在 ----
  // 只对**块级**归属（key !== ''）生效：整文件单元的节点每次整文件变化都在，
  // 把它们算进去会让「改一个字节」碰到该源全部 supports 边。
  for (const edge of edges) {
    const origin = originOfEdge(edge);
    if (!origin) continue;
    for (const endpoint of [edge.from, edge.to]) {
      const endpointHomes = homes.get(endpoint) || [];
      const producedByOrigin = endpointHomes.some(
        (home) => home.source === origin.source && home.key === origin.key
      );
      if (producedByOrigin) continue;
      for (const home of endpointHomes) {
        if (home.key === '') continue;
        unitAt(home).edgeIds.add(edgeKeyOf(edge));
      }
    }
  }

  // ---- 跨块 Corrects / Supersedes 闭包 ----
  const claimsOf = new Map(); // 'source\0key' -> [claim ids]
  for (const node of nodes) {
    if (node.type !== 'Claim') continue;
    const home = (homes.get(node.id) || [])[0];
    if (!home || home.key === '') continue;
    const token = home.source + '\u0000' + home.key;
    if (!claimsOf.has(token)) claimsOf.set(token, []);
    claimsOf.get(token).push(node.id);
  }
  const edgesOf = new Map(); // 'source\0key' -> [edge keys]
  for (const edge of edges) {
    const origin = originOfEdge(edge);
    if (!origin || origin.key === '') continue;
    const token = origin.source + '\u0000' + origin.key;
    if (!edgesOf.has(token)) edgesOf.set(token, []);
    edgesOf.get(token).push(edgeKeyOf(edge));
  }

  for (const edge of edges) {
    if (edge.type !== 'corrects' && edge.type !== 'supersedes') continue;
    const fromHome = (homes.get(edge.from) || [])[0];
    const toHome = (homes.get(edge.to) || [])[0];
    if (!fromHome || !toHome || fromHome.key === '' || toHome.key === '') continue;
    const fromUnit = unitAt(fromHome);
    const toToken = toHome.source + '\u0000' + toHome.key;
    if (edge.type === 'corrects') {
      // 被更正块的 Claim 记录（validTo / lineage）与它产出的边（validTo）都会变。
      for (const id of claimsOf.get(toToken) || []) fromUnit.nodeIds.add(id);
      for (const key of edgesOf.get(toToken) || []) fromUnit.edgeIds.add(key);
    } else if (String(edge.from).startsWith('event:adr:') || String(edge.from).startsWith('event:adr-')) {
      // ADR supersedes：被取代 ADR 的 Event（status/validTo）与 Claim 变。
      fromUnit.nodeIds.add(edge.to);
      for (const id of claimsOf.get(toToken) || []) fromUnit.nodeIds.add(id);
    }
  }

  // ---- 规范化 ----
  const out = [];
  for (const [source, byKey] of units) {
    for (const [key, unit] of byKey) {
      out.push({
        source: source,
        blockKey: key,
        blockHash: unit.blockHash,
        nodeIds: [...unit.nodeIds].sort(compareText),
        edgeIds: [...unit.edgeIds].sort(compareText),
      });
    }
  }
  out.sort((a, b) => compareText(a.source, b.source) || compareText(a.blockKey, b.blockKey));
  return out;
}

/** 覆盖检查：graph 里每条记录都必须被某个单元认领。 */
function assertComplete(graph, units) {
  const nodes = new Set();
  const edges = new Set();
  for (const unit of units) {
    for (const id of unit.nodeIds) nodes.add(id);
    for (const key of unit.edgeIds) edges.add(key);
  }
  const missingNodes = [];
  const missingEdges = [];
  for (const node of graph.nodes || []) if (!nodes.has(node.id)) missingNodes.push(node.id);
  for (const edge of graph.edges || []) {
    const key = edge.from + '\u0000' + edge.type + '\u0000' + edge.to;
    if (!edges.has(key)) missingEdges.push(key);
  }
  if (missingNodes.length || missingEdges.length) {
    const error = new Error('E_DERIVE_BLOCKS_INCOMPLETE: ' +
      missingNodes.length + ' node(s), ' + missingEdges.length + ' edge(s) unclaimed');
    error.code = 'E_DERIVE_BLOCKS_INCOMPLETE';
    error.missingNodes = missingNodes;
    error.missingEdges = missingEdges;
    throw error;
  }
  return true;
}

module.exports = {
  BLOCK_SCHEMA,
  blocksOf,
  inventoryOf,
  inventoryOfSource,
  attribute,
  assertComplete,
  fileOf,
  makeIdLocator,
  nodeAnchorOf,
};
