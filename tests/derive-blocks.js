'use strict';

/**
 * `shared/derive-blocks.js` 的锁。
 *
 * 块契约是 deps/v2 的地基：块切分错了、hash 把块外字节算进来了、或者归属漏了
 * 一条记录，增量就会静默地与全量不一致。所以这里锁的都是**性质**，不是数字：
 *
 *   1. log 的块 key / hash 只覆盖块自身字节；追加一块不动前面的 hash。
 *   2. requirements 的 status 在块外（`## Open` / `## Done`），搬家必须改 hash。
 *   3. 真实 derive 的 530 节点 / 578 边每条都被单元认领（`assertComplete`）。
 *   4. 跨块 Corrects 把被更正块的 Claim 与出边并进更正块单元。
 *   5. 没有 `blocks()` 的 derive 退化成整文件单单元，图字节与今天一致。
 */

const fs = require('fs');
const path = require('path');

const { assert, test, makePocket, ROOT } = require('./harness');
const blocks = require(path.join(ROOT, 'shared', 'derive-blocks'));
const store = require(path.join(ROOT, 'shared', 'graph-store'));
const snapshotModule = require(path.join(ROOT, 'shared', 'memory-snapshot'));

const TURNS = 24;
const ADRS = 2;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateOf(turn) {
  return '2026-' + pad2(1 + (turn % 12)) + '-' + pad2(1 + (turn % 28));
}

function renderBlock(turn, overrides) {
  const o = overrides || {};
  const lines = ['## T' + turn + ' · ' + (o.gist || ('第 ' + turn + ' 轮改动')) + ' · [arch]'];
  lines.push('--- WHEN: ' + dateOf(turn) + ' 10:0' + (turn % 10) + ' ---', '');
  lines.push('### User', '- 用户原话：做第 ' + turn + ' 件事', '');
  lines.push('### Action', '- 修改 ' + (o.file || ('src/mod' + turn + '.js')) + ' — 改第 ' + turn + ' 处');
  if (o.corrects) lines.push('- Corrects T' + o.corrects + ': 上一轮写错了');
  lines.push('');
  lines.push('### Uncertain', '- ❓ 不确定第 ' + turn + ' 处是否要回滚', '');
  return lines.join('\n');
}

function renderLog(overrides) {
  const out = ['# ContextPocket · LOG', ''];
  for (let turn = 1; turn <= TURNS; turn++) {
    out.push('--- SESSION: ' + dateOf(turn) + ' ---', '');
    out.push(renderBlock(turn, (overrides || {})[turn]));
  }
  return out.join('\n');
}

function renderDecisions() {
  const out = ['# Decisions', ''];
  for (let a = 1; a <= ADRS; a++) {
    out.push('## ADR-' + a + ' · 结论 ' + a + ' · T' + (a * 6));
    out.push('- Context: 问题 ' + a);
    out.push('- Decision: 选 A');
    out.push('- Supersedes: none', '');
  }
  return out.join('\n');
}

function renderRequirements(status) {
  return [
    '# Requirements',
    '',
    '## ' + status,
    '',
    '- [ ] R1 需要离线可用 (opened T3)',
    '- [ ] R2 需要零依赖 (opened T4)',
    '',
  ].join('\n');
}

/** 一个真实格式的小口袋，返回 { pocketDir, sources }。 */
function makeFixture(tag, overrides) {
  const made = makePocket(tag);
  const pocketDir = made.pocketDir;
  fs.writeFileSync(path.join(pocketDir, 'log.md'), renderLog(overrides), 'utf8');
  fs.writeFileSync(path.join(pocketDir, 'decisions.md'), renderDecisions(), 'utf8');
  fs.writeFileSync(path.join(pocketDir, 'requirements.md'), renderRequirements('Open'), 'utf8');
  const sources = {};
  for (const name of fs.readdirSync(pocketDir)) {
    if (/\.md$/i.test(name)) sources[name] = fs.readFileSync(path.join(pocketDir, name), 'utf8');
  }
  const snapshot = snapshotModule.createSnapshot(pocketDir);
  sources.__snapshot__ = snapshotModule.canonicalJson({
    head: snapshot.git.head,
    changedFilesHash: snapshot.git.changedFilesHash,
  });
  return { pocketDir, sources, graph: snapshot.nodeGraph };
}

test('derive-blocks: log 块 key 是 turn，hash 只覆盖块字节', () => {
  const { sources } = makeFixture('blocks-log');
  const list = blocks.blocksOf(sources, 'log.md');
  assert.strictEqual(list.length, TURNS);
  assert.deepStrictEqual(list.map((item) => item.key), Array.from({ length: TURNS }, (_, i) => 'T' + (i + 1)));
  for (const item of list) assert.ok(/^sha256:[0-9a-f]{64}$/.test(item.hash));
  assert.ok(!list.some((item) => item.key === ''), 'blocksOf 不报整文件单元');
});

test('derive-blocks: 追加一块不改前面任何块的 hash', () => {
  const { sources } = makeFixture('blocks-append');
  const before = blocks.blocksOf(sources, 'log.md');
  const next = Object.assign({}, sources);
  next['log.md'] = renderLog({}) + '\n' + renderBlock(TURNS + 1, { gist: '追加的一轮' }) + '\n';
  const after = blocks.blocksOf(next, 'log.md');
  assert.strictEqual(after.length, TURNS + 1);
  const afterByKey = new Map(after.map((item) => [item.key, item.hash]));
  let changed = 0;
  for (const item of before) if (afterByKey.get(item.key) !== item.hash) changed++;
  assert.strictEqual(changed, 0, '追加块不许改动前面块的 hash');
  assert.strictEqual(after[after.length - 1].key, 'T' + (TURNS + 1));
});

test('derive-blocks: requirements 的 status 在块外，搬家必须改 hash', () => {
  const openText = renderRequirements('Open');
  const doneText = renderRequirements('Done');
  const open = blocks.blocksOf({ 'requirements.md': openText }, 'requirements.md');
  const done = blocks.blocksOf({ 'requirements.md': doneText }, 'requirements.md');
  assert.deepStrictEqual(open.map((item) => item.key), ['R1', 'R2']);
  assert.notStrictEqual(open[0].hash, done[0].hash, 'Open → Done 是块外字节变化，必须改 hash');
  // 条目本身没动：条目的 hash 与 status 标题绑在一起，所以两条都变。
  assert.notStrictEqual(open[1].hash, done[1].hash);
});

test('derive-blocks: 真实 derive 的每条记录都有单元认领', () => {
  const { sources, graph } = makeFixture('blocks-cover');
  const units = blocks.attribute(sources, graph);
  assert.strictEqual(graph.nodes.length > 0, true);
  assert.strictEqual(graph.edges.length > 0, true);
  blocks.assertComplete(graph, units); // 不完整会抛 E_DERIVE_BLOCKS_INCOMPLETE

  const homes = new Set(units.map((unit) => unit.source));
  for (const name of Object.keys(sources)) assert.ok(homes.has(name), '源 ' + name + ' 必须有一个单元');
  const whole = units.filter((unit) => unit.blockKey === '');
  assert.strictEqual(whole.length, Object.keys(sources).length, '每个源都有一个整文件兜底单元');
});

test('derive-blocks: 认不出的 ADR 标题让 decisions.md 退化，整文件仍认领 ADR 节点', () => {
  const { pocketDir, sources: base } = makeFixture('blocks-degraded');
  // bootstrap 模板里就有这句示例标题：看起来像 ADR、但不是规范形态。
  // decisionsSpec 的规则是整文件退化 —— 此时 ADR 事件没有块可认领，但不能算未归属。
  const bad = '## ADR-1 · <title, e.g. "Use Express over NestJS"> · T<n>\n\n' + renderDecisions();
  fs.writeFileSync(path.join(pocketDir, 'decisions.md'), bad, 'utf8');
  const sources = Object.assign({}, base, { 'decisions.md': bad });
  const graph = snapshotModule.createSnapshot(pocketDir).nodeGraph;

  assert.strictEqual(blocks.blocksOf(sources, 'decisions.md').length, 0, '非规范标题必须整文件退化');
  const units = blocks.attribute(sources, graph);
  blocks.assertComplete(graph, units); // 退化后 ADR Event 仍必须被整文件单元认领

  const adrUnit = units.filter((unit) => unit.source === 'decisions.md' && unit.blockKey === '');
  assert.strictEqual(adrUnit.length, 1, 'decisions.md 必须有整文件兜底单元');
  const adrEvents = graph.nodes.filter((node) => node.type === 'Event' && String(node.id).indexOf('event:adr:') === 0);
  assert.ok(adrEvents.length > 0, '夹具必须派生 ADR 事件');
  for (const node of adrEvents) {
    assert.ok(adrUnit[0].nodeIds.indexOf(node.id) !== -1, node.id + ' 必须归入 decisions.md 的整文件单元');
  }
});

test('derive-blocks: knowledge.md 的 k:K1 事件归入 K1 块而不是未归属', () => {
  const { pocketDir, sources: base } = makeFixture('blocks-knowledge');
  const knowledge = [
    '# Knowledge · K1',
    '',
    '## K1 · Windows 分支通过 cmd.exe 打开浏览器',
    '- Topic: index.ts/openDashboard',
    '- Kind: pitfall',
    '- Status: active',
    '- Confidence: observed',
    '- Sources: T1',
    '- Updated: 2026-12-02',
    '',
    '### Facts',
    '- Windows 分支通过 `cmd.exe /c start` 打开仪表盘 URL。',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(pocketDir, 'knowledge.md'), knowledge, 'utf8');
  const sources = Object.assign({}, base, { 'knowledge.md': knowledge });
  const graph = snapshotModule.createSnapshot(pocketDir).nodeGraph;

  assert.strictEqual(blocks.blocksOf(sources, 'knowledge.md').length, 1);
  const units = blocks.attribute(sources, graph);
  blocks.assertComplete(graph, units); // k:K1 曾被拼成 k:k:K1，graph rebuild 直接报未归属
  const kUnit = units.find((unit) => unit.source === 'knowledge.md' && unit.blockKey === 'K1');
  const kNode = graph.nodes.find((node) => node.id === 'event:k:K1');
  assert.ok(kUnit && kNode, '夹具必须派生 knowledge.md 的 K1 单元与 event:k:K1');
  assert.ok(kUnit.nodeIds.indexOf(kNode.id) !== -1, 'event:k:K1 必须归入 K1 块');
});

test('derive-blocks: 跨块 Corrects 把被更正块的 Claim 与出边并进更正块单元', () => {
  const overrides = {};
  overrides[12] = { corrects: 11 };
  const { sources, graph } = makeFixture('blocks-corrects', overrides);
  const units = blocks.attribute(sources, graph);
  blocks.assertComplete(graph, units);

  const byKey = new Map(units.filter((unit) => unit.source === 'log.md').map((unit) => [unit.blockKey, unit]));
  const corrector = byKey.get('T12');
  assert.ok(corrector, 'T12 必须有单元');
  // Corrects 改的是被更正块 **Claim 的血缘 / validTo**，不是它的 Event 字节。
  const targetClaims = graph.nodes
    .filter((node) => node.type === 'Claim' && (node.provenance || {}).node === 'T11')
    .map((node) => node.id);
  assert.ok(targetClaims.length > 0, '夹具里 T11 必须有 Claim');
  for (const id of targetClaims) {
    assert.ok(corrector.nodeIds.indexOf(id) !== -1, 'T11 的 Claim ' + id + ' 必须并进 T12');
  }
  const targetEdge = corrector.edgeIds.filter((key) => key.indexOf('event:T11\u0000') === 0
    && key.indexOf('\u0000file:src/mod11.js') === key.length - '\u0000file:src/mod11.js'.length);
  assert.ok(targetEdge.length > 0, 'T11 指向 src/mod11.js 的出边（validTo 会变）必须并进 T12');
  // 被更正块自己的单元仍然存在（它自己的产出没有变少）
  assert.ok(byKey.get('T11').nodeIds.indexOf('event:T11') !== -1);
});

test('derive-blocks: 没有 blocks() 的 derive 退化为整文件单单元，图字节不变', () => {
  const { sources, graph } = makeFixture('blocks-fallback');

  // 真实产出，但把 units 拿掉、也不给 blocks()：store 只能按源拆。
  // 每个源都报全图，让「图」与块契约路径完全一致，差异只剩 deps 布局。
  const plain = () => ({ nodes: graph.nodes, edges: graph.edges });
  const state = store.buildState(sources, plain);
  assert.strictEqual(state.deps.schema, 'deps/v2');
  for (const unit of state.deps.units) assert.strictEqual(unit.blockKey, '', '退化路径只能有整文件单元');

  // 同一份图，走块契约：nodes/edges/leaves 三段必须逐字节相同（deps 布局不同是设计）。
  const byUnits = (srcs, names) => {
    const want = new Set(names);
    const units = blocks.attribute(srcs, graph).filter((unit) => want.has(unit.source));
    const nodeIds = new Set();
    const edgeIds = new Set();
    for (const unit of units) {
      for (const id of unit.nodeIds) nodeIds.add(id);
      for (const key of unit.edgeIds) edgeIds.add(key);
    }
    return {
      nodes: graph.nodes.filter((node) => nodeIds.has(node.id)),
      edges: graph.edges.filter((edge) => edgeIds.has(edge.from + '\u0000' + edge.type + '\u0000' + edge.to)),
      units,
    };
  };
  byUnits.blocks = blocks.blocksOf;
  const withBlocks = store.buildState(sources, byUnits);

  const a = store.serializeState(state);
  const b = store.serializeState(withBlocks);
  for (const name of ['nodes.bin', 'edges.bin', 'leaves.bin', 'adjacency.bin', 'strings.bin']) {
    assert.ok(a.segments[name].equals(b.segments[name]), name + ' 必须逐字节相同');
  }
  assert.strictEqual(a.manifest.graphRoot, b.manifest.graphRoot);
});
