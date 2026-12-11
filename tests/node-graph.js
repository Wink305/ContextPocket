'use strict';

/**
 * 3.8 Node Graph v4：节点/边形状、3.6 legacy 映射、occurredAt 投影、确定性与可重建。
 */

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, makeLinkedPocket, writePocketFile, ROOT } = require('./harness');
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const { buildNodeGraph, digestGraph, NODE_FIELDS, EDGE_FIELDS } = require(path.join(ROOT, 'lib', 'node-graph'));
const { deriveLinks } = require(path.join(ROOT, 'lib', 'links-core'));
const writer = require(path.join(ROOT, 'lib', 'writer'));

function graphOf(pocketDir) {
  return buildNodeGraph(pocketDir, { snapshot: createSnapshot(pocketDir) });
}

function nodeById(graph, id) {
  return graph.nodes.find((node) => node.id === id);
}

test('node graph: every node carries the v4 fields, event dates and legacy ids', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-shape');
  const graph = graphOf(pocketDir);

  assert.strictEqual(graph.schema, 'node-graph/v4');
  assert.ok(graph.nodes.length > 0);
  for (const node of graph.nodes) {
    for (const field of NODE_FIELDS) {
      assert.ok(Object.prototype.hasOwnProperty.call(node, field), `${node.id} 缺字段 ${field}`);
    }
    assert.match(node.contentHash, /^sha256:[0-9a-f]{64}$/, `${node.id} 的 contentHash 形状不对`);
  }

  // Event 保留 legacyId：旧图 ID 不能被替换，否则 recall / why / graph 全断。
  const t1 = nodeById(graph, 'event:T1');
  assert.ok(t1, 'Event:T1 必须存在');
  assert.strictEqual(t1.type, 'Event');
  assert.strictEqual(t1.legacyId, 'T1');
  assert.strictEqual(t1.provenance.legacyId, 'T1');
  assert.strictEqual(t1.occurredAt, 20758, 'WHEN date becomes an epoch day');

  const adr = nodeById(graph, 'event:adr:ADR-1');
  assert.ok(adr);
  assert.strictEqual(adr.legacyId, 'adr:ADR-1');

  // File 节点直接沿用旧 ID，方便既有查询继续按 file: 前缀定位。
  assert.ok(nodeById(graph, 'file:src/a.ts'));
  assert.strictEqual(nodeById(graph, 'file:src/a.ts').legacyId, 'file:src/a.ts');

  // Claim 复用 memory-ir 的 claim ID。
  const claims = graph.nodes.filter((node) => node.type === 'Claim');
  assert.ok(claims.length > 0);
  const irClaimIds = new Set(createSnapshot(pocketDir).ir.assertions.map((item) => item.id));
  for (const claim of claims) assert.ok(irClaimIds.has(claim.id), `${claim.id} 不是 IR 的 claim ID`);
});

/**
 * `occurredAt` 的四种输入形状 —— 这是 v4 唯一新增的语义，必须逐条钉死。
 *
 * 规则（`docs/CANONICALIZATION.md` §3.3）：`WHEN` 的明确日期取**本地日历日**；
 * 带时区的 `CP-EVENT at` 取该时刻所在的 **UTC 日**；没有明确日期时是 `null`，
 * 不拿轮次号、不拿 mtime 顶上。
 */
test('node graph: occurredAt follows WHEN day/range/text and CP-EVENT zones, and is null without a date', () => {
  const { pocketDir } = makePocket('node-graph-occurred-at');
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG', '',
    '--- SESSION: 2026-11-01 ---', '',
    '## T1 · 区间 · [架构]',
    '--- WHEN: 2026-11-01 → 2026-11-03 ---', '',
    '### Action', '- 改 src/a.ts', '',
    '## T2 · 只有天 · [架构]',
    '--- WHEN: 2026-11-02 (day) ---', '',
    '### Action', '- 改 src/a.ts', '',
    '## T3 · 用户原话 · [架构]',
    '--- WHEN: stated: 上周三下午 ---', '',
    '### Action', '- 改 src/a.ts', '',
    '## T4 · 没有时间行 · [架构]', '',
    '### Action', '- 改 src/a.ts', '',
    '## T5 · 带时区的 CP-EVENT · [架构]',
    '--- CP-EVENT: evt_0123456789abcdef0123456789abcdef | at: 2026-12-03T20:30:00+08:00 ---', '',
    '### Action', '- 改 src/a.ts', '',
    '## T6 · 跨 UTC 日的 CP-EVENT · [架构]',
    '--- CP-EVENT: evt_fedcba9876543210fedcba9876543210 | at: 2026-12-03T00:30:00+08:00 ---', '',
    '### Action', '- 改 src/a.ts', '',
  ].join('\n'));

  const graph = graphOf(pocketDir);
  const occurredAt = (id) => nodeById(graph, id).occurredAt;

  // 区间取起点那一天；只有天就取那一天。
  assert.strictEqual(occurredAt('event:T1'), 20758, 'WHEN 区间必须取起点日 2026-11-01');
  assert.strictEqual(occurredAt('event:T2'), 20759, 'WHEN (day) 必须取 2026-11-02');
  // 原话不做换算；没有时间行也不编一个。
  assert.strictEqual(occurredAt('event:T3'), null, 'stated 原话没有明确日期，必须是 null');
  assert.strictEqual(occurredAt('event:T4'), null, '没有 WHEN / CP-EVENT 时必须是 null');
  // 带时区的时刻按 UTC 日：+08:00 的 20:30 仍是 UTC 的 12-03，00:30 已退回 UTC 的 12-02。
  assert.strictEqual(occurredAt('event:T5'), 20790, '+08:00 20:30 落在 UTC 的 2026-12-03');
  assert.strictEqual(occurredAt('event:T6'), 20789, '+08:00 00:30 落在 UTC 的 2026-12-02');

  // recordedAt 的轮次语义不动：它仍是 T 号，不跟着变成日期。
  for (const turn of [1, 2, 3, 4, 5, 6]) {
    assert.strictEqual(occurredAt('event:T' + turn) === undefined, false, 'T' + turn + ' 必须有 occurredAt 字段');
  }
  assert.strictEqual(nodeById(graph, 'event:T1').recordedAt, 1, 'recordedAt 仍是轮次序号');
  assert.strictEqual(nodeById(graph, 'event:T5').recordedAt, 5, 'recordedAt 不因 CP-EVENT 变成日期');
});

test('node graph: edges carry source, evidence strength and scope, and cover the required types', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-edges');
  const graph = graphOf(pocketDir);

  for (const edge of graph.edges) {
    for (const field of EDGE_FIELDS) {
      assert.ok(Object.prototype.hasOwnProperty.call(edge, field), `${edge.type} 缺字段 ${field}`);
    }
    assert.ok(edge.source, `${edge.type} ${edge.from}→${edge.to} 缺 source`);
    assert.ok(['strong', 'weak', 'inferred', 'verified'].includes(edge.evidenceStrength),
      `${edge.type} 的 evidenceStrength 不在枚举内: ${edge.evidenceStrength}`);
    assert.ok(edge.scope, `${edge.type} ${edge.from}→${edge.to} 缺 scope`);
    assert.ok(!['intra', 'cross'].includes(edge.scope), 'scope must not encode edge span');
    assert.ok(['intra', 'cross'].includes(edge.span), 'span must encode edge locality');
  }

  const types = new Set(graph.edges.map((edge) => edge.type));
  assert.ok(types.has('supports'), 'Event → Claim 的 supports 边必须存在');
  assert.ok(types.has('affects'), 'Event → File 的 affects 边必须存在');
  assert.ok(types.has('corrects'), 'T2 Corrects T1 必须投影成 corrects 边');
  assert.ok(types.has('supersedes'), 'ADR-2 Supersedes ADR-1 必须投影成 supersedes 边');

  // corrects 的方向：更正者 → 被更正者。
  const correction = graph.edges.find((edge) =>
    edge.type === 'corrects' && edge.from === 'event:T2' && edge.to === 'event:T1');
  assert.ok(correction, JSON.stringify(graph.edges.filter((e) => e.type === 'corrects')));
  assert.strictEqual(correction.source, 'log.md');
});

test('node graph: tags and preferences remain annotations, not claims or evidence records', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-annotations');
  writePocketFile(pocketDir, 'preferences.md', [
    '# Preferences · T3',
    '',
    '- output: concise',
    '',
  ].join('\n'));

  const graph = graphOf(pocketDir);
  const annotations = ['架构', 'output: concise'];
  const semanticNodes = graph.nodes.filter((node) => node.type === 'Claim' || node.type === 'Evidence');
  for (const annotation of annotations) {
    assert.ok(!semanticNodes.some((node) => node.label === annotation),
      `${annotation} must remain annotation metadata`);
  }
  assert.ok(graph.nodes.some((node) => node.type === 'Event'
    && node.provenance.tags.includes('架构')), 'tags remain on event provenance');
});

test('node graph: refutes comes from explicit contradiction and weak evidence stays weak', () => {
  const { pocketDir } = makePocket('node-graph-refutes');
  fs.writeFileSync(path.join(pocketDir, 'knowledge.md'), [
    '# Knowledge',
    '',
    '## K1 · 缓存策略 · [arch]',
    '- Sources: T1',
    '- Status: active',
    '- Confidence: normal',
    '',
    '### Facts',
    '- 进程内缓存足够',
    '',
    '## K2 · 缓存策略反例 · [arch]',
    '- Sources: T1',
    '- Status: active',
    '- Confidence: normal',
    '- Conflicts: K1',
    '',
    '### Facts',
    '- 多实例下进程内缓存不一致',
    '',
  ].join('\n'));
  writer.appendLogBlock(pocketDir, {
    gist: '初版',
    tags: ['arch'],
    user: ['先做缓存'],
    action: ['修改 src/cache.js — 进程内缓存'],
    conflictCheck: false,
  });

  const graph = graphOf(pocketDir);
  const refute = graph.edges.find((edge) => edge.type === 'refutes');
  assert.ok(refute, JSON.stringify(graph.edges.filter((edge) => edge.type === 'refutes')));
  assert.strictEqual(refute.evidenceStrength, 'weak', '矛盾是弱证据，不能当成证明');
});

test('node graph: deterministic bytes and rebuildable after deleting every cache', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-determinism');
  const first = graphOf(pocketDir);
  const second = graphOf(pocketDir);
  assert.strictEqual(digestGraph(first), digestGraph(second));

  // 删掉所有派生缓存后重建：结果必须逐字节相同（图是纯派生投影）。
  const assets = path.join(pocketDir, 'assets');
  if (fs.existsSync(assets)) {
    for (const entry of fs.readdirSync(assets)) {
      fs.unlinkSync(path.join(assets, entry));
    }
  }
  const rebuilt = graphOf(pocketDir);
  assert.strictEqual(digestGraph(rebuilt), digestGraph(first));
  assert.strictEqual(JSON.stringify(rebuilt.nodes), JSON.stringify(first.nodes));
  assert.strictEqual(JSON.stringify(rebuilt.edges), JSON.stringify(first.edges));
});

test('node graph: legacy graph is unchanged by the projection', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-legacy');
  const before = deriveLinks(pocketDir);
  graphOf(pocketDir);
  const after = deriveLinks(pocketDir);
  assert.strictEqual(JSON.stringify(after.nodes), JSON.stringify(before.nodes));
  assert.strictEqual(JSON.stringify(after.edges), JSON.stringify(before.edges));
});

test('node graph: a contract adds a Contract node and explicit veto violations only', () => {
  const { pocketDir } = makePocket('node-graph-contract');
  writer.appendLogBlock(pocketDir, {
    gist: '禁止写密钥',
    tags: ['veto'],
    user: ['不要记录密钥'],
    action: ['修改 src/a.js — 脱敏'],
    conflictCheck: false,
  });
  const snapshot = createSnapshot(pocketDir);
  const contract = {
    task: '改认证',
    snapshotId: snapshot.snapshotId,
    verdict: 'GO',
    reasonCodes: [],
    hardConstraints: [{
      claimId: 'T1:veto', kind: 'veto', source: 'log.md#T1', eventId: 'T1',
    }],
  };
  const graph = buildNodeGraph(pocketDir, { snapshot, contract });
  const contractNode = graph.nodes.find((node) => node.type === 'Contract');
  assert.ok(contractNode, '带契约时必须出现 Contract 节点');
  assert.strictEqual(contractNode.scope, 'task');

  const violations = graph.edges.filter((edge) => edge.type === 'violates');
  assert.strictEqual(violations.length, 1);
  assert.strictEqual(violations[0].from, 'event:T1');
  assert.strictEqual(violations[0].to, contractNode.id);

  // 没有显式验证证据时，verifies 边一条都不该凭空出现。
  assert.strictEqual(graph.edges.filter((edge) => edge.type === 'verifies').length, 0);
});

test('node graph: node fields are ordered and stable for JSON consumers', () => {
  const { pocketDir } = makeLinkedPocket('node-graph-order');
  const graph = graphOf(pocketDir);
  const first = graph.nodes[0];
  assert.deepStrictEqual(Object.keys(first), NODE_FIELDS);
  const edge = graph.edges[0];
  assert.deepStrictEqual(Object.keys(edge), EDGE_FIELDS);
  // 排序契约：节点按 id，边按 type/from/to。
  const ids = graph.nodes.map((node) => node.id);
  assert.deepStrictEqual(ids, ids.slice().sort());
});
