'use strict';

/**
 * ContextPocket — Node Graph v4（3.8）
 *
 * 这是既有 links 图之上的一层**纯派生投影**，不是第二套图数据库：
 *
 *   Markdown（唯一真值） → links-core 派生边 → Node Graph v1/v2/v3（本文件）
 *
 * 为什么还要多一层：3.5 的图是"检索用的关系"，边只带 type/source/tId，
 * 无法回答"这条结论的证据强度是多少、它属于哪个作用域、它是否已被更正"。
 * 3.6 的契约需要这些字段才能决定 GO / ASK / STOP。
 *
 * v3 只做一件事：把"治理"与"推演"也变成图上的事实 ——
 *   Rule        声明式项目规则（来自 policy.md），违反时出 violates 边；
 *   Hypothesis  反事实分支（**永远** status=hypothetical，不进主图）；
 *   Impact      影响分析的预测结果（同样只存在于 overlay 里）。
 *
 * 铁律：
 *   - 不替换旧图 ID：每个节点都保留 legacyId，recall / why / graph 的行为不变；
 *   - 图是纯派生：删掉任何缓存都必须能重建出字节相同的结果；
 *   - 边必须带 source、evidenceStrength、scope；弱证据不能单独支撑 GO；
 *   - 假设节点与假设边只能出现在 buildHypothesisOverlay 的产物里，
 *     绝不混进真实图 —— 否则"图里说的"和"事实"就再也分不开了。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { toEpochDay } = require('./graph-primitives');

const NODE_GRAPH_SCHEMA = 'node-graph/v5';

/** 节点类型全集（v5）。消费方不必靠 if 链猜有哪些类型。 */
const NODE_TYPES = [
  'Event', 'Claim', 'Evidence', 'File', 'Contract', 'Constraint', 'Decision',
  'Commit', 'Test', 'Workflow', 'Symbol',
  'Hypothesis', 'Impact', 'Rule', 'Conflict',
];

/** 边类型全集（v5）。 */
const EDGE_TYPES = [
  'affects', 'depends-on', 'supports', 'refutes', 'verifies', 'violates',
  'supersedes', 'corrects', 'implements', 'assumed-in', 'declared',
  'hypothetical', 'predicts', 'conflicts-with',
];

/** 节点统一字段（缺省也显式写出，消费方不必猜字段是否存在）。 */
const NODE_FIELDS = [
  'id', 'type', 'contentHash', 'source', 'recordedAt', 'occurredAt', 'validFrom', 'validTo',
  'scope', 'status', 'evidenceStrength', 'provenance', 'legacyId', 'label',
];

/** 边统一字段。 */
const EDGE_FIELDS = [
  'from', 'to', 'type', 'source', 'evidenceStrength', 'scope', 'recordedAt',
  'occurredAt', 'span', 'basis', 'validFrom', 'validTo', 'provenance',
];

// 既有 links 边 → v3 边类型。
//
// 只映射语义确定的那些；`opened-in` / `completed-in` / `tagged` /
// `last-changed` / `duplicate-of` 是检索用的结构关系，v1 不硬套成语义边 ——
// 宁可少一条边，也不把"曾在某轮被打开"说成"支持某条结论"。
//
// `decided-in` 在 v3 里改判为 `depends-on`：ADR 是在某一轮被决定的，
// 那一轮的代码变了，这条决策就该重审。没有这条边，影响分析无法识别
// "哪些 ADR 需要重审"——而那正是 3.7 核心体验里点名要回答的问题。
const EDGE_MAP = {
  'modifies': 'affects',
  'mentions': 'affects',
  'implements': 'affects',
  'covers': 'affects',
  'last-changed': 'affects',
  'decided-in': 'depends-on',
  'supersedes': 'supersedes',
  'contradicts': 'refutes',
  'derived-from': 'supports',
};

function sha256(value) {
  return 'sha256:' + crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

/** 稳定 JSON（与 memory-snapshot 同一规则，避免两个模块各写一套）。 */
function stableJson(value) {
  const { canonicalJson } = require('./memory-snapshot');
  return canonicalJson(value);
}

/**
 * 字节序比较，不用 localeCompare。
 *
 * 图与回执要求"同一输入字节相同"，而 localeCompare 的结果随 ICU 版本和
 * 语言环境变化：本机排序和 CI 排序不同，回执就会在换机器时无故失效。
 * 这里只按码位比较，跟运行环境的本地化设置无关。
 */
function compareStrings(a, b) {
  if (a === b) return 0;
  return String(a) < String(b) ? -1 : 1;
}

function contentHashOf(node) {
  // 只对"内容"取哈希：身份字段（source/时间）变了内容没变时，
  // contentHash 仍应相同 —— 它是"这段文字是不是同一段"，不是"这条记录是否同一行"。
  return sha256(stableJson({
    type: node.type,
    label: node.label,
    status: node.status,
    scope: node.scope,
  }));
}

function baseNode(fields) {
  const node = Object.assign({
    id: '',
    type: '',
    contentHash: '',
    source: null,
    recordedAt: null,
    occurredAt: null,
    validFrom: null,
    validTo: null,
    scope: 'pocket',
    status: 'active',
    evidenceStrength: 'strong',
    provenance: null,
    legacyId: null,
    label: '',
  }, fields);
  node.contentHash = contentHashOf(node);
  return node;
}

function dateEpochDay(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return toEpochDay(text);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
    return toEpochDay(text);
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(text)) {
    return toEpochDay(text.slice(0, 10));
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text)) {
    return toEpochDay(text.slice(0, 10));
  }
  return null;
}

function occurredAtForBlock(block) {
  if (block && block.eventAt) return dateEpochDay(block.eventAt);
  const when = block && block.when;
  if (!when) return null;
  return dateEpochDay(when.date || when.from || null);
}

/** 既有图节点类型 → v1 节点类型。file 单独成 File 节点，tag 不投影。 */
function eventTypeFor(legacyType) {
  switch (legacyType) {
    case 'turn':
    case 'correction':
      return 'Event';
    case 'decision':
    case 'requirement':
    case 'K':
      return 'Event';
    default:
      return null;
  }
}

/**
 * claim 的证据强度由它自己的状态决定，而不是由"它写在 Markdown 里"决定。
 * 声明为不确定 / 草稿 / 过期的东西，只能算弱证据。
 */
function claimStrength(assertion) {
  const status = String(assertion.status || '');
  if (status === 'declared_uncertain' || status === 'draft' || status === 'stale') return 'weak';
  if (assertion.temporalState === 'corrected' || assertion.temporalState === 'superseded') return 'inferred';
  if (assertion.kind === 'uncertainty') return 'weak';
  return 'strong';
}

function claimStatus(assertion) {
  if (assertion.temporalState === 'corrected') return 'corrected';
  if (assertion.temporalState === 'superseded') return 'superseded';
  if (assertion.temporalState === 'ended') return 'ended';
  if (String(assertion.status || '') === 'declared_uncertain') return 'uncertain';
  if (String(assertion.status || '') === 'draft') return 'draft';
  if (String(assertion.status || '') === 'stale') return 'stale';
  return 'active';
}

/** 边的证据强度：既有边的 evidence 字段（strong/weak）决定，缺省按强处理。 */
function edgeStrength(edge) {
  return edge.evidence === 'weak' ? 'weak' : 'strong';
}

function scopeForNode(node, pocketDir) {
  // 3.6 只有一种真实作用域：整个口袋。文件节点收窄到它的路径，
  // 这样影响分析才有地方挂"哪些结论依赖这个文件"。
  if (node.type === 'file' && node.id.indexOf('file:') === 0) return 'file:' + node.id.slice(5);
  return 'pocket';
}

/**
 * 从既有派生图与 Memory IR 构建 Node Graph v1。
 *
 * @param {string} pocketDir
 * @param {object} [options]
 * @param {object} [options.snapshot] 已建好的快照（复用 IR 与 legacy 图）
 * @param {object} [options.contract] 可选契约；带上时加入 Contract 节点与 violates 边
 * @returns {{schema: string, nodes: object[], edges: object[], stats: object}}
 */
function buildNodeGraph(pocketDir, options = {}) {
  const snapshot = options.snapshot;
  const legacy = (snapshot && snapshot.legacyGraph) || require('./links-core').deriveLinks(pocketDir);
  const ir = (snapshot && snapshot.ir) || require('./memory-ir').compileMemoryIR(pocketDir, { graph: legacy });
  const tags = (snapshot && snapshot.eventTags) || collectTags(legacy);
  const parsedLog = require('./parser').parseLogAll(pocketDir);
  const occurredAtByTurn = new Map();
  for (const block of parsedLog.blocks || []) {
    if (Number.isInteger(block.id)) occurredAtByTurn.set(block.id, occurredAtForBlock(block));
  }
  const occurredAtForRecord = (value) => {
    if (Number.isInteger(value)) {
      return occurredAtByTurn.has(value) ? occurredAtByTurn.get(value) : null;
    }
    return dateEpochDay(value);
  };

  const nodes = new Map();
  const edges = new Map();
  const unmapped = {};

  const addNode = (node) => {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
    return nodes.get(node.id);
  };

  const addEdge = (edge) => {
    const record = Object.assign({
      from: '',
      to: '',
      type: '',
      source: null,
      evidenceStrength: 'strong',
      scope: 'pocket',
      recordedAt: null,
      occurredAt: null,
      span: 'intra',
      basis: null,
      validFrom: null,
      validTo: null,
      provenance: null,
    }, edge);
    // 边去重键与既有图一致：同一对节点、同一种关系只留一条。
    const key = [record.from, record.type, record.to].join('\u0000');
    if (!edges.has(key)) edges.set(key, record);
    return record;
  };

  // ---- Event 节点：既有图的 turn / correction / ADR / R / K ----
  const legacyToEvent = new Map();
  for (const node of legacy.nodes) {
    const type = eventTypeFor(node.type);
    if (!type) continue;
    const id = 'event:' + node.id;
    legacyToEvent.set(node.id, id);
    addNode(baseNode({
      id,
      type,
      label: node.label || node.id,
      source: node.source || null,
      recordedAt: node.recordedAt === undefined ? null : node.recordedAt,
      occurredAt: occurredAtForRecord(node.recordedAt),
      validFrom: node.validFrom === undefined ? null : node.validFrom,
      validTo: node.validTo === undefined ? null : node.validTo,
      scope: 'pocket',
      status: node.validTo === null || node.validTo === undefined ? 'active' : 'ended',
      evidenceStrength: node.type === 'K' && node.status === 'stale' ? 'weak' : 'strong',
      provenance: {
        legacyId: node.id,
        legacyType: node.type,
        tags: tags[node.id] || [],
        archived: !!node.archived,
      },
      legacyId: node.id,
    }));
  }

  // ---- File 节点：仓库相对路径 ----
  for (const node of legacy.nodes) {
    if (node.type !== 'file') continue;
    const rel = node.id.slice(5);
    addNode(baseNode({
      id: 'file:' + rel,
      type: 'File',
      label: rel,
      source: 'code-map.md',
      recordedAt: null,
      validFrom: null,
      validTo: null,
      scope: 'file:' + rel,
      status: 'active',
      evidenceStrength: 'strong',
      provenance: { legacyId: node.id, legacyType: 'file' },
      legacyId: node.id,
    }));
  }

  // ---- Evidence 节点：来源文件 + Git 快照 ----
  const sources = (snapshot && snapshot.sources) || [];
  for (const source of sources) {
    addNode(baseNode({
      id: 'evidence:file:' + source.path,
      type: 'Evidence',
      label: source.path,
      source: source.path,
      recordedAt: null,
      validFrom: null,
      validTo: null,
      scope: 'pocket',
      status: 'active',
      evidenceStrength: 'strong',
      provenance: { kind: 'source-file', sha256: source.sha256, bytes: source.bytes },
      legacyId: null,
    }));
  }
  if (snapshot && snapshot.git) {
    addNode(baseNode({
      id: 'evidence:git:' + (snapshot.git.changedFilesHash || '').replace(/^sha256:/, '').slice(0, 16),
      type: 'Evidence',
      label: 'git working tree',
      source: 'git',
      recordedAt: null,
      validFrom: null,
      validTo: null,
      scope: 'pocket',
      status: 'active',
      evidenceStrength: 'strong',
      provenance: {
        kind: 'git-snapshot',
        head: snapshot.git.head,
        branch: snapshot.git.branch,
        dirty: snapshot.git.dirty,
        changedFilesHash: snapshot.git.changedFilesHash,
      },
      legacyId: null,
    }));
  }

  // ---- Claim 节点：直接复用 memory-ir 的 claim ID ----
  const claimByNode = new Map();
  for (const assertion of ir.assertions) {
    const strength = claimStrength(assertion);
    const status = claimStatus(assertion);
    const recordedOccurrence = occurredAtForRecord(assertion.recordedAt);
    addNode(baseNode({
      id: assertion.id,
      type: 'Claim',
      label: assertion.text,
      source: assertion.source,
      recordedAt: assertion.recordedAt === undefined ? null : assertion.recordedAt,
      occurredAt: recordedOccurrence !== null ? recordedOccurrence : dateEpochDay(assertion.recordedOn),
      validFrom: assertion.validFrom === undefined ? null : assertion.validFrom,
      validTo: assertion.validTo === undefined ? null : assertion.validTo,
      scope: assertion.scope || 'pocket',
      status,
      evidenceStrength: strength,
      provenance: {
        kind: assertion.kind,
        node: assertion.node,
        section: assertion.section,
        temporalState: assertion.temporalState || 'unspecified',
        lineage: (assertion.lineage || []).map((entry) => ({
          type: entry.type, from: entry.from, to: entry.to, source: entry.source,
        })),
      },
      legacyId: null,
    }));
    if (!claimByNode.has(assertion.node)) claimByNode.set(assertion.node, []);
    claimByNode.get(assertion.node).push(assertion.id);
  }

  // ---- Claim 归属：Event --supports--> Claim ----
  for (const [legacyNodeId, claimIds] of claimByNode) {
    const eventId = legacyToEvent.get(legacyNodeId);
    if (!eventId) continue;
    for (const claimId of claimIds) {
      const claim = nodes.get(claimId);
      addEdge({
        from: eventId,
        to: claimId,
        type: 'supports',
        source: claim ? claim.source : null,
        evidenceStrength: claim ? claim.evidenceStrength : 'strong',
        scope: claim ? claim.scope : 'pocket',
        recordedAt: claim ? claim.recordedAt : null,
        occurredAt: claim ? claim.occurredAt : null,
        validFrom: claim ? claim.validFrom : null,
        validTo: claim ? claim.validTo : null,
        provenance: { kind: 'asserted-by', legacyId: legacyNodeId },
      });
    }
  }

  // ---- 来源文件 --supports--> Claim：谁写下这条 claim，证据就来自哪个文件 ----
  for (const assertion of ir.assertions) {
    const filePath = String(assertion.source || '').split('#')[0];
    const evidenceId = 'evidence:file:' + filePath;
    if (!nodes.has(evidenceId)) continue;
    const claim = nodes.get(assertion.id);
    addEdge({
      from: evidenceId,
      to: assertion.id,
      type: 'supports',
      source: assertion.source,
      evidenceStrength: claimStrength(assertion) === 'weak' ? 'weak' : 'strong',
      scope: 'pocket',
      recordedAt: assertion.recordedAt === undefined ? null : assertion.recordedAt,
      occurredAt: claim ? claim.occurredAt : null,
      validFrom: assertion.validFrom === undefined ? null : assertion.validFrom,
      validTo: assertion.validTo === undefined ? null : assertion.validTo,
      provenance: { kind: 'source-document', section: assertion.section },
    });
  }

  // ---- 既有边 → v1 语义边 ----
  for (const edge of legacy.edges) {
    let type = EDGE_MAP[edge.type] || null;
    // `references` 只有显式 corrects/fix 才是更正；普通引用是结构关系，不投影。
    if (edge.type === 'references' && (edge.via === 'corrects' || edge.via === 'fix')) type = 'corrects';
    if (!type) {
      unmapped[edge.type] = (unmapped[edge.type] || 0) + 1;
      continue;
    }

    let from = legacyToEvent.get(edge.from) || (edge.from.indexOf('file:') === 0 ? edge.from : null);
    let to = legacyToEvent.get(edge.to) || (edge.to.indexOf('file:') === 0 ? edge.to : null);

    // derived-from：K 节点 → 它的来源。语义方向是"来源支持笔记"，
    // 既有边的方向是 K → 来源，这里翻转为 来源 --supports--> K。
    if (edge.type === 'derived-from' && from && to) {
      const swap = from;
      from = to;
      to = swap;
    }
    if (!from || !to || !nodes.has(from) || !nodes.has(to)) {
      unmapped[edge.type] = (unmapped[edge.type] || 0) + 1;
      continue;
    }

    addEdge({
      from,
      to,
      type,
      source: edge.source || null,
      evidenceStrength: edgeStrength(edge),
      scope: 'pocket',
      recordedAt: edge.recordedAt === undefined ? null : edge.recordedAt,
      occurredAt: occurredAtForRecord(edge.recordedAt),
      span: edge.span || 'intra',
      basis: edge.basis === undefined ? null : edge.basis,
      validFrom: edge.validFrom === undefined ? null : edge.validFrom,
      validTo: edge.validTo === undefined ? null : edge.validTo,
      provenance: {
        legacyType: edge.type,
        via: edge.via || null,
        tId: edge.tId === undefined ? null : edge.tId,
      },
    });
  }

  // ---- 3.7 project bindings：只读 Attachments 中的显式绑定 ----
  // test:/workflow:/symbol:/commit: 都是声明，除非同一块有明确验证词才产生 verifies。
  const parsed = parsedLog;
  for (const block of (parsed.blocks || [])) {
    const eventId = 'event:' + (block.id === null ? '' : 'T' + block.id);
    const eventNodeId = legacyToEvent.get(eventId.replace(/^event:/, ''));
    if (!eventNodeId) continue;
    const attachments = (block.sections && block.sections.Attachments) || [];
    for (const item of attachments) {
      const text = String(item);
      let match;
      match = /^test:(.+)$/i.exec(text.trim());
      if (match) {
        const rel = match[1].trim();
        const id = 'test:' + rel;
        addNode(baseNode({ id, type: 'Test', label: rel, source: block.source || 'log.md', recordedAt: block.eventAt || null, occurredAt: occurredAtForBlock(block), scope: 'file:' + rel, status: 'declared', evidenceStrength: 'weak', provenance: { kind: 'explicit-attachment', eventId: block.eventId, legacyId: 'T' + block.id }, legacyId: null }));
        addEdge({ from: eventNodeId, to: id, type: 'declared', source: block.source || 'log.md', evidenceStrength: 'weak', scope: 'file:' + rel, recordedAt: block.eventAt || null, occurredAt: occurredAtForBlock(block), provenance: { kind: 'test-binding', explicit: true } });
        // v5：声明不产生 verifies。显式验证声明只落 declared 边；真正的 verifies
        // 只能由实际摄入的测试证据（record-test / Evidence Fabric）产生。
        if (/\b(passed|verified|verifies)\b/i.test(attachments.join('\n')) || /\b(pass|verify|验证通过|通过)\b/i.test((block.sections.Action || []).join('\n'))) {
          addEdge({ from: id, to: eventNodeId, type: 'declared', basis: 'declared-verification', source: block.source || 'log.md', evidenceStrength: 'weak', scope: 'file:' + rel, recordedAt: block.eventAt || null, occurredAt: occurredAtForBlock(block), provenance: { kind: 'test-binding', explicit: true, eventId: block.eventId } });
        }
        continue;
      }
      match = /^workflow:(.+)$/i.exec(text.trim());
      if (match) {
        const rel = match[1].trim();
        const id = 'workflow:' + rel;
        addNode(baseNode({ id, type: 'Workflow', label: rel, source: block.source || 'log.md', recordedAt: block.eventAt || null, occurredAt: occurredAtForBlock(block), scope: 'file:' + rel, status: 'declared', evidenceStrength: 'weak', provenance: { kind: 'explicit-attachment', eventId: block.eventId }, legacyId: null }));
        addEdge({ from: eventNodeId, to: id, type: 'declared', source: block.source || 'log.md', evidenceStrength: 'weak', scope: 'file:' + rel, recordedAt: block.eventAt || null, occurredAt: occurredAtForBlock(block), provenance: { kind: 'workflow-binding', explicit: true } });
        continue;
      }
      match = /^symbol:(.+)$/i.exec(text.trim());
      if (match) {
        const binding = match[1].trim();
        const hash = binding.indexOf('#');
        if (hash > 0) {
          const file = binding.slice(0, hash);
          const name = binding.slice(hash + 1);
          if (file && name) {
            const id = 'symbol:' + file + '#' + name;
            addNode(baseNode({ id, type: 'Symbol', label: name, source: block.source || 'log.md', recordedAt: block.eventAt || null, occurredAt: occurredAtForBlock(block), scope: 'file:' + file, status: 'declared', evidenceStrength: 'weak', provenance: { kind: 'explicit-symbol', file, name, eventId: block.eventId }, legacyId: null }));
            addEdge({ from: eventNodeId, to: id, type: 'affects', source: block.source || 'log.md', evidenceStrength: 'weak', scope: 'file:' + file, recordedAt: block.eventAt || null, occurredAt: occurredAtForBlock(block), provenance: { kind: 'explicit-symbol-binding' } });
          }
        }
        continue;
      }
      match = /^commit:(.+)$/i.exec(text.trim());
      if (match) {
        const sha = match[1].trim();
        const valid = /^[0-9a-f]{7,40}$/i.test(sha);
        const id = 'commit:' + (valid ? sha.toLowerCase() : 'unresolved:' + sha);
        addNode(baseNode({ id, type: 'Commit', label: valid ? sha.toLowerCase() : sha, source: block.source || 'log.md', recordedAt: block.eventAt || null, occurredAt: occurredAtForBlock(block), scope: 'pocket', status: valid ? 'unverified' : 'unresolved', evidenceStrength: 'weak', provenance: { kind: valid ? 'explicit-sha' : 'unresolved-commit', eventId: block.eventId }, legacyId: null }));
        addEdge({ from: eventNodeId, to: id, type: 'affects', source: block.source || 'log.md', evidenceStrength: 'weak', scope: 'pocket', recordedAt: block.eventAt || null, occurredAt: occurredAtForBlock(block), provenance: { kind: 'explicit-commit-binding' } });
      }
    }
  }

  // ---- Rule 节点与 violates 边：项目规则是图上的真实事实，不是假设 ----
  // 规则来自 policy.md 的声明式块；这里只把"规则存在"和"规则被违反"
  // 投影成节点与边，求值本身在规则检查模块里做（同一份 snapshot）。
  // 满足的规则**不出 verifies 边**：一条规则通过并不等于某个 claim 为真，
  // 把两者混在一起会让 verifies 失去"显式验证证据"的含义。
  const provisional = {
    nodes: [...nodes.values()],
    edges: [...edges.values()],
  };
  const projectPolicy = resolvePolicy(pocketDir, options, ir, legacy, provisional);
  for (const rule of projectPolicy.rules || []) {
    if (rule.problems && rule.problems.length > 0) continue;
    addNode(baseNode({
      id: ruleNodeId(rule),
      type: 'Rule',
      label: rule.title || rule.id,
      source: 'policy.md',
      recordedAt: null,
      validFrom: null,
      validTo: null,
      scope: rule.scope === 'pocket' ? 'pocket' : 'project',
      status: 'active',
      // 规则是用户亲手写的声明，不是推断出来的证据。
      evidenceStrength: 'strong',
      provenance: {
        kind: 'declarative-rule',
        ruleId: rule.id,
        op: rule.op,
        severity: rule.severity,
        evidence: rule.evidence || [],
      },
      legacyId: null,
    }));
  }
  for (const rule of (projectPolicy.rules || [])) {
    if (rule.status !== 'violated') continue;
    const from = ruleNodeId(rule);
    const target = violationTarget(rule);
    if (!target || !nodes.has(from) || !nodes.has(target)) continue;
    addEdge({
      from,
      to: target,
      type: 'violates',
      source: 'policy.md',
      evidenceStrength: 'strong',
      scope: 'project',
      recordedAt: null,
      validFrom: null,
      validTo: null,
      provenance: { kind: 'rule-violation', op: rule.op, observed: rule.observed },
    });
  }

  // ---- Contract 节点与显式 veto ----
  // verifies / violates 只允许来自显式证据。3.6 里唯一能自动成立的显式证据是
  // 用户亲手写的 `[veto]`：它不是推断，是一条明确的禁止。
  const contract = options.contract;
  if (contract) {
    const contractId = contractNodeId(contract);
    addNode(baseNode({
      id: contractId,
      type: 'Contract',
      label: contract.task || 'contract',
      source: 'contract',
      recordedAt: null,
      validFrom: null,
      validTo: null,
      scope: 'task',
      status: contract.verdict === 'STOP' ? 'blocked' : 'active',
      evidenceStrength: 'strong',
      provenance: {
        snapshotId: contract.snapshotId,
        verdict: contract.verdict,
        reasonCodes: contract.reasonCodes || [],
      },
      legacyId: null,
    }));
    for (const constraint of contract.hardConstraints || []) {
      if (constraint.kind !== 'veto') continue;
      const from = constraint.eventId ? 'event:' + constraint.eventId : null;
      if (!from || !nodes.has(from)) continue;
      addEdge({
        from,
        to: contractId,
        type: 'violates',
        source: constraint.source,
        evidenceStrength: 'strong',
        scope: 'task',
        recordedAt: null,
        validFrom: null,
        validTo: null,
        provenance: { kind: 'explicit-veto', claimId: constraint.claimId },
      });
    }
  }

  // ---- Conflict 节点（v5）：合并内核物化的唯一冲突真相表示 ----
  // 只读已提交的冲突账本；未合并的 journal / inbox 永远不进入图。
  try {
    const conflictStore = require('./conflict-node');
    if (conflictStore && typeof conflictStore.listConflictNodes === 'function') {
      for (const wrapper of conflictStore.listConflictNodes(pocketDir)) {
        if (!wrapper || !wrapper.node) continue;
        addNode(baseNode(Object.assign({}, wrapper.node)));
        for (const edge of wrapper.edges || []) {
          if (edge && edge.from === wrapper.node.id) addEdge(Object.assign({}, edge));
        }
      }
    }
  } catch (error) {
    if (!error || error.code !== 'MODULE_NOT_FOUND') throw error;
  }

  const outNodes = [...nodes.values()].map(orderNode).sort((a, b) => compareStrings(a.id, b.id));

  const outEdges = [...edges.values()].map(orderEdge).sort((a, b) => compareStrings(a.type, b.type) ||
    compareStrings(a.from, b.from) ||
    compareStrings(a.to, b.to));

  const byType = {};
  for (const node of outNodes) byType[node.type] = (byType[node.type] || 0) + 1;
  const edgesByType = {};
  for (const edge of outEdges) edgesByType[edge.type] = (edgesByType[edge.type] || 0) + 1;

  return {
    schema: NODE_GRAPH_SCHEMA,
    projection: NODE_GRAPH_SCHEMA,
    nodes: outNodes,
    edges: outEdges,
    stats: {
      nodes: outNodes.length,
      edges: outEdges.length,
      byType,
      edgesByType,
      unmapped,
    },
  };
}

/** 固定字段顺序，保证 JSON 输出稳定。节点与边各一份，避免两处手抄字段表。 */
function orderNode(node) {
  const ordered = {};
  for (const field of NODE_FIELDS) ordered[field] = node[field] === undefined ? null : node[field];
  return ordered;
}

/**
 * `span` 是 schema 里唯一一个**非空枚举**且带缺省的边字段（`intra`）。
 *
 * 这里不能像别的字段那样拿 `null` 补位：`null` 过不了 `EDGE_FIELD_SPEC` 的 key 校验，
 * 于是同一条边在 overlay 路径（本函数）与 store 路径（`addEdge` → `projectEdge`）
 * 会得到两种形状 —— 前者写进 JSON 是 `null`，后者一进 `canonicalEdgeBytes` 就抛
 * `E_CANON_KEY_FIELD`。缺省值只允许有一个来源，就是 schema。
 */
function orderEdge(edge) {
  const ordered = {};
  for (const field of EDGE_FIELDS) {
    const value = edge[field] === undefined ? null : edge[field];
    ordered[field] = (field === 'span' && value === null) ? 'intra' : value;
  }
  return ordered;
}

function collectTags(legacy) {
  const tags = {};
  for (const edge of legacy.edges || []) {
    if (edge.type !== 'tagged' || !/^T\d+$/.test(edge.from) || edge.to.indexOf('tag:') !== 0) continue;
    const tag = edge.to.slice(4);
    if (!tags[edge.from]) tags[edge.from] = [];
    if (!tags[edge.from].includes(tag)) tags[edge.from].push(tag);
  }
  for (const id of Object.keys(tags)) tags[id].sort();
  return tags;
}

/** Contract 节点 ID：由任务 + 快照 + 判定决定，同一契约重复构建得到同一 ID。 */
function contractNodeId(contract) {
  const { canonicalJson } = require('./memory-snapshot');
  return 'contract:' + sha256(canonicalJson({
    task: contract.task || '',
    snapshotId: contract.snapshotId || '',
    verdict: contract.verdict || '',
    constraints: (contract.hardConstraints || []).map((item) => item.claimId).sort(),
  })).replace(/^sha256:/, '').slice(0, 16);
}

/** 图摘要：用于缓存校验与"删掉缓存能重建"的断言。 */
function digestGraph(graph) {
  const { canonicalJson } = require('./memory-snapshot');
  return sha256(canonicalJson({ nodes: graph.nodes, edges: graph.edges }));
}

/** 规则节点 ID：规则 id 本身已经带命名空间，缺前缀时补上。 */
function ruleNodeId(rule) {
  const id = String((rule && rule.id) || '');
  return id.indexOf('rule:') === 0 ? id : 'rule:' + id;
}

/**
 * 一条被违反的规则指向哪个节点。
 *
 * 只认能精确落到单个节点上的算子：`edge-absent` / `changed-files-none`
 * 说的是"集合为空"，没有单一目标，宁可不出边也不随便挑一个背锅。
 */
function violationTarget(rule) {
  const assert = rule.assert || {};
  switch (rule.op) {
    case 'file-exists':
    case 'file-absent':
    case 'json-path-absent':
    case 'json-path-equals':
      return assert.path ? 'file:' + assert.path : null;
    case 'claim-present':
    case 'claim-absent':
      return assert.claimId ? String(assert.claimId) : null;
    default:
      return null;
  }
}

/**
 * 在**同一份**快照上求值项目规则。
 *
 * 规则求值需要 git（changed-files-none）、IR（claim-*）与图（edge-absent），
 * 而图正在构建中 —— 所以这里把"已经建好的节点与边"作为 provisional 图传进去。
 * 用真实快照时直接复用；裸调用 buildNodeGraph 时补一次轻量身份快照，
 * 而不是把 git 当成空数组（那会让 changed-files-none 假装通过）。
 */
function resolvePolicy(pocketDir, options, ir, legacy, provisional) {
  const { POLICY_FILE, checkPolicy } = require('./policy');
  if (!fs.existsSync(path.join(pocketDir, POLICY_FILE))) return { rules: [], errors: [] };
  if (options.policy) return options.policy;
  const base = options.snapshot || require('./memory-snapshot').snapshotIdentity(pocketDir);
  const ctx = Object.assign({}, base, {
    ir: base.ir || ir,
    legacyGraph: base.legacyGraph || legacy,
    nodeGraph: provisional,
  });
  return checkPolicy(pocketDir, { snapshot: ctx });
}

/**
 * 把场景分支与影响报告投影成假设节点/边。
 *
 * 这是 v3 里唯一允许产出 Hypothesis / Impact 的地方，产物**永远**标记
 * status=hypothetical、provenance.hypothetical=true，并且只作为独立 overlay
 * 返回 —— 绝不合并进 buildNodeGraph 的真实图。删掉它不丢任何事实。
 *
 * @param {object} baseGraph 真实图（用于判断哪些 claim 真的存在）
 * @param {object} result scenario.run 的结果
 * @returns {{schema:string, hypothetical:boolean, nodes:object[], edges:object[], stats:object}}
 */
function buildHypothesisOverlay(baseGraph, result) {
  const nodes = new Map();
  const edges = new Map();
  const known = new Set(((baseGraph && baseGraph.nodes) || []).map((node) => node.id));

  const addNode = (node) => {
    const ordered = orderNode(node);
    if (!nodes.has(ordered.id)) nodes.set(ordered.id, ordered);
    return ordered.id;
  };
  const addEdge = (edge) => {
    const ordered = orderEdge(edge);
    const key = [ordered.from, ordered.type, ordered.to].join('\u0000');
    if (!edges.has(key)) edges.set(key, ordered);
  };

  for (const branch of (result && result.branches) || []) {
    const id = 'hypothesis:' + slug(branch.id);
    addNode({
      id,
      type: 'Hypothesis',
      label: branch.label || branch.id,
      source: 'scenario',
      recordedAt: null,
      validFrom: null,
      validTo: null,
      scope: 'task',
      // 反事实产物永远是假设：它不代表项目相信这件事，只代表"如果…会怎样"。
      status: 'hypothetical',
      evidenceStrength: 'inferred',
      provenance: {
        hypothetical: true,
        branchId: branch.id,
        baseSnapshotId: result.base ? result.base.snapshotId : null,
        verdict: branch.verdict,
        transition: branch.transition,
        mutations: (branch.mutations || []).map((item) => item.op + ':' + item.file),
      },
      legacyId: null,
    });

    for (const report of branch.impact || []) {
      const impactId = 'impact:' + slug(branch.id) + ':' + slug(report.target);
      addNode({
        id: impactId,
        type: 'Impact',
        label: 'impact of ' + report.target,
        source: 'scenario',
        recordedAt: null,
        validFrom: null,
        validTo: null,
        scope: report.target.indexOf('file:') === 0 ? report.target : 'pocket',
        status: 'hypothetical',
        evidenceStrength: 'inferred',
        provenance: {
          hypothetical: true,
          target: report.target,
          truncated: !!report.truncated,
          groups: report.summary || null,
        },
        legacyId: null,
      });
      addEdge({
        from: id,
        to: impactId,
        type: 'predicts',
        source: 'scenario',
        evidenceStrength: 'inferred',
        scope: 'task',
        recordedAt: null,
        validFrom: null,
        validTo: null,
        provenance: { hypothetical: true, target: report.target },
      });
      for (const claimId of (report.claimIds || []).slice(0, 20)) {
        if (!known.has(claimId)) continue;
        addEdge({
          from: impactId,
          to: claimId,
          type: 'hypothetical',
          source: 'scenario',
          evidenceStrength: 'inferred',
          scope: 'task',
          recordedAt: null,
          validFrom: null,
          validTo: null,
          provenance: { hypothetical: true, reason: 'would-be-affected' },
        });
      }
    }

    // 契约判定变化：把分支新增的约束挂到假设节点上，方便 graph show 追问。
    for (const claimId of (branch.constraintIds || [])) {
      if (!known.has(claimId)) continue;
      addEdge({
        from: id,
        to: claimId,
        type: 'hypothetical',
        source: 'scenario',
        evidenceStrength: 'inferred',
        scope: 'task',
        recordedAt: null,
        validFrom: null,
        validTo: null,
        provenance: { hypothetical: true, reason: 'branch-constraint', verdict: branch.verdict },
      });
    }
  }

  const outNodes = [...nodes.values()].sort((a, b) => compareStrings(a.id, b.id));
  const outEdges = [...edges.values()].sort((a, b) => compareStrings(a.type, b.type) ||
    compareStrings(a.from, b.from) ||
    compareStrings(a.to, b.to));
  const byType = {};
  for (const node of outNodes) byType[node.type] = (byType[node.type] || 0) + 1;

  return {
    schema: NODE_GRAPH_SCHEMA,
    projection: NODE_GRAPH_SCHEMA,
    hypothetical: true,
    nodes: outNodes,
    edges: outEdges,
    stats: { nodes: outNodes.length, edges: outEdges.length, byType },
  };
}

/** 假设节点 ID 的 slug：只留 ASCII 安全字符，保证跨机器同一 scenario 同一 ID。 */
function slug(value) {
  const text = String(value === undefined || value === null ? '' : value);
  const safe = text.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return safe || 'unnamed';
}

module.exports = {
  NODE_GRAPH_SCHEMA,
  NODE_FIELDS,
  EDGE_FIELDS,
  EDGE_MAP,
  NODE_TYPES,
  EDGE_TYPES,
  buildNodeGraph,
  buildHypothesisOverlay,
  orderNode,
  orderEdge,
  digestGraph,
  contractNodeId,
  ruleNodeId,
  claimStrength,
  claimStatus,
};
