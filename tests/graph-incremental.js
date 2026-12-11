'use strict';

/**
 * 增量 vs 全量属性测试 + 缓存损坏 fuzz（3.8 P0 探针 · 第 6 步）
 *
 * 两条断言，都是硬约束：
 *   1. **增量必须与全量逐字节一致** —— 比的是 `serializeState()` 的完整输出
 *      （manifest + 全部 segment 字节），外加 `graphRoot` 与完整节点/边集合。
 *   2. **缓存损坏后不返回错误结果** —— 要么干净地拒绝（已知 E_CACHE_* 码），
 *      要么返回的仍然逐字节等于原状态。任何"半截结果"或非 StoreError 的崩溃都算失败。
 *
 * 变异算子按 ROADMAP 的 12 类写：追加一轮 log、修改 Action 文件列表、删除某轮、
 * 新增 ADR、修改 ADR 结论、加/删 tag、归档某轮、修改 preferences、插入 correction、
 * 修改 WHEN 日期、重排两个小节、写入后还原（哈希不变的对照）。
 *
 * **探针的口径**：这里用的是合成口袋格式与合成 derive，不是真实的 node-graph.js 解析器。
 * 它证明的是「存储层的增量合并在 12 类源变异下与全量一致」，**不**证明真实 derive
 * 是源局部的 —— 那是接入主线那一步的事（真实 derive 的源局部性要单独验）。
 *
 * 种子固定，默认 20261102；`CONTEXTPOCKET_FUZZ_SEED=<n>` 可换一批序列。
 */

const path = require('path');
const { assert, test, ROOT } = require('./harness');

const store = require(path.join(ROOT, 'shared', 'graph-store'));
const primitives = require(path.join(ROOT, 'shared', 'graph-primitives'));

const SEED = Number(process.env.CONTEXTPOCKET_FUZZ_SEED || 20261102);
const SEQUENCES = 500;
const FUZZ_ROUNDS = 500;

/** mulberry32：固定种子下完全可复现，失败能按 seed + 序号重放。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, list) {
  return list[Math.floor(rng() * list.length)];
}

// ============================================================
// 合成口袋（探针用，不接主线）
// ============================================================

function makeBlock(turn, gist, extra) {
  return Object.assign({
    turn,
    gist,
    tags: [],
    when: null,
    affects: [],
    action: '',
    decision: null,
    correction: null,
    ref: null,
    archived: false,
  }, extra || {});
}

function renderBlock(block) {
  const lines = ['## ' + block.turn + ' · ' + block.gist];
  if (block.tags.length > 0) lines.push('tags: ' + block.tags.join(' '));
  if (block.when) lines.push('when: ' + block.when);
  if (block.affects.length > 0) lines.push('affects: ' + block.affects.join(' '));
  if (block.action) lines.push('action: ' + block.action);
  if (block.decision) lines.push('decision: ' + block.decision);
  if (block.correction) lines.push('correction: ' + block.correction);
  if (block.ref) lines.push('ref: ' + block.ref);
  if (block.archived) lines.push('archived');
  return lines.join('\n');
}

function renderSource(blocks) {
  return blocks.map(renderBlock).join('\n\n') + '\n';
}

function renderModel(model) {
  const sources = {};
  for (const name of Object.keys(model).sort(primitives.compareByCodePoint)) {
    sources[name] = renderSource(model[name]);
  }
  return sources;
}

function baseModel() {
  return {
    'log.md': [
      makeBlock('T1', '初版索引', { tags: ['arch'], when: '2026-11-01', affects: ['src/a.js', 'src/b.js'], action: '修改 src/a.js' }),
      makeBlock('T2', '缓存策略', { tags: ['veto'], when: '2026-11-02', affects: ['src/cache.js'], action: '禁止记录密钥' }),
      makeBlock('T3', '接口收敛', { tags: ['arch', 'inferred'], when: '2026-11-03', affects: ['src/api.js'], action: '改签名', ref: 'file:src/missing.js' }),
      makeBlock('T4', '回归修复', { tags: [], when: '2026-11-04', affects: ['src/a.js'], action: '修 bug' }),
    ],
    'preferences.md': [
      makeBlock('P1', '回复用简体中文', { tags: ['pref'] }),
      makeBlock('P2', '不要 LaTeX', { tags: ['pref'] }),
    ],
    'adr-01.md': [
      makeBlock('A1', '存储选型', { tags: ['adr'], when: '2026-10-20', affects: ['src/store.js'], decision: '用 CAS 记录' }),
    ],
  };
}

function parseBlocks(body) {
  const blocks = [];
  let current = null;
  for (const rawLine of String(body).split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.indexOf('## ') === 0) {
      const match = /^##\s+([A-Z]+\d+)\s+·\s*(.*)$/.exec(line);
      current = match ? makeBlock(match[1], match[2]) : null;
      if (current) blocks.push(current);
      continue;
    }
    if (!current) continue;
    if (line.indexOf('tags:') === 0) current.tags = line.slice(5).trim().split(/\s+/).filter(Boolean);
    else if (line.indexOf('when:') === 0) current.when = line.slice(5).trim();
    else if (line.indexOf('affects:') === 0) current.affects = line.slice(8).trim().split(/\s+/).filter(Boolean);
    else if (line.indexOf('action:') === 0) current.action = line.slice(7).trim();
    else if (line.indexOf('decision:') === 0) current.decision = line.slice(9).trim();
    else if (line.indexOf('correction:') === 0) current.correction = line.slice(11).trim();
    else if (line.indexOf('ref:') === 0) current.ref = line.slice(4).trim();
    else if (line.indexOf('archived') === 0) current.archived = true;
  }
  return blocks;
}

/**
 * 源局部派生：每个源只产出自己的节点与边。
 *
 * 故意让 `file:` / `tag:` 节点可被多个源产出，并且把产出者写进 `provenance` ——
 * 同一个 id 多源时"谁赢"必须由源名码点序决定，赢家算错字节就不同。
 */
function derive(sources, names) {
  const nodes = [];
  const edges = [];
  for (const name of names) {
    const blocks = parseBlocks(sources[name] === undefined ? '' : sources[name]);
    for (const block of blocks) {
      const eventId = 'event:' + block.turn;
      const turnNumber = Number(block.turn.replace(/^[A-Z]+/, ''));
      nodes.push({
        id: eventId,
        type: 'Event',
        label: block.gist,
        source: name,
        recordedAt: turnNumber,
        status: block.archived ? 'ended' : 'active',
        evidenceStrength: block.tags.indexOf('inferred') === -1 ? 'strong' : 'inferred',
      });
      for (const tag of block.tags) {
        nodes.push({ id: 'tag:' + tag, type: 'Rule', label: tag, source: name, provenance: { by: name } });
        edges.push({ from: eventId, to: 'tag:' + tag, type: 'declared', source: name });
      }
      for (const file of block.affects) {
        nodes.push({ id: 'file:' + file, type: 'File', label: file, source: name, provenance: { by: name } });
        edges.push({ from: eventId, to: 'file:' + file, type: 'affects', source: name, recordedAt: turnNumber });
      }
      if (block.decision) {
        const decisionId = 'decision:' + block.turn;
        nodes.push({ id: decisionId, type: 'Decision', label: block.decision, source: name, recordedAt: turnNumber });
        edges.push({ from: eventId, to: decisionId, type: 'implements', source: name });
      }
      if (block.correction) {
        const correctionId = 'correction:' + block.turn;
        nodes.push({ id: correctionId, type: 'Claim', label: block.correction, source: name, recordedAt: turnNumber, status: 'corrected' });
        edges.push({ from: correctionId, to: eventId, type: 'corrects', source: name });
      }
      if (block.ref) {
        // 故意允许指向不存在的节点：悬空边必须被数出来，不许悄悄丢。
        edges.push({ from: eventId, to: block.ref, type: 'depends-on', source: name, evidenceStrength: 'weak' });
      }
    }
  }
  return { nodes, edges };
}

// ============================================================
// 12 类变异算子
// ============================================================

function allBlocks(model) {
  const out = [];
  for (const name of Object.keys(model)) {
    for (const block of model[name]) out.push({ name, block });
  }
  return out;
}

function logBlocks(model) {
  return model['log.md'].map((block) => ({ name: 'log.md', block }));
}

const OPERATORS = [
  {
    name: 'append-log-turn',
    apply(model, rng) {
      const turn = 'T' + (100 + Math.floor(rng() * 900));
      model['log.md'].push(makeBlock(turn, '新增轮次 ' + turn, {
        tags: [pick(rng, ['arch', 'veto', 'bug', 'inferred'])],
        when: '2026-11-' + String(10 + Math.floor(rng() * 18)).padStart(2, '0'),
        affects: ['src/' + pick(rng, ['a.js', 'b.js', 'c.js', 'd.js'])],
        action: '改动 ' + turn,
      }));
    },
  },
  {
    name: 'change-action-files',
    apply(model, rng) {
      const target = pick(rng, logBlocks(model));
      target.block.affects = ['src/' + pick(rng, ['x.js', 'y.js', 'a.js']), 'src/' + pick(rng, ['z.js', 'b.js'])];
    },
  },
  {
    name: 'delete-turn',
    apply(model, rng) {
      const blocks = model['log.md'];
      if (blocks.length <= 1) return;
      blocks.splice(Math.floor(rng() * blocks.length), 1);
    },
  },
  {
    name: 'add-adr',
    apply(model, rng) {
      const index = Object.keys(model).filter((name) => name.indexOf('adr-') === 0).length + 1;
      const name = 'adr-' + String(index).padStart(2, '0') + '.md';
      model[name] = [makeBlock('A' + index, '新增决策 ' + index, {
        tags: ['adr'],
        when: '2026-10-' + String(10 + Math.floor(rng() * 18)).padStart(2, '0'),
        affects: ['src/store.js'],
        decision: '结论 ' + index,
      })];
    },
  },
  {
    name: 'change-adr-decision',
    apply(model, rng) {
      const adrs = Object.keys(model).filter((name) => name.indexOf('adr-') === 0);
      if (adrs.length === 0) return;
      const name = pick(rng, adrs);
      const block = pick(rng, model[name]);
      block.decision = '修订结论 ' + Math.floor(rng() * 1000);
    },
  },
  {
    name: 'toggle-tag',
    apply(model, rng) {
      const target = pick(rng, allBlocks(model));
      const tag = pick(rng, ['arch', 'veto', 'pref', 'adr', 'inferred', 'bug']);
      const at = target.block.tags.indexOf(tag);
      if (at === -1) target.block.tags.push(tag);
      else target.block.tags.splice(at, 1);
    },
  },
  {
    name: 'archive-turn',
    apply(model, rng) {
      const target = pick(rng, allBlocks(model));
      target.block.archived = !target.block.archived;
    },
  },
  {
    name: 'edit-preferences',
    apply(model, rng) {
      const block = pick(rng, model['preferences.md']);
      block.gist = '偏好 ' + Math.floor(rng() * 1000);
    },
  },
  {
    name: 'insert-correction',
    apply(model, rng) {
      const target = pick(rng, logBlocks(model));
      target.block.correction = '更正 ' + Math.floor(rng() * 1000);
    },
  },
  {
    name: 'change-when',
    apply(model, rng) {
      const target = pick(rng, allBlocks(model));
      target.block.when = '2026-12-' + String(1 + Math.floor(rng() * 28)).padStart(2, '0');
    },
  },
  {
    name: 'swap-sections',
    apply(model, rng) {
      // 内容集合不变、只是顺序变了：图必须一模一样，但源哈希变了，所以会走重建。
      const blocks = model['log.md'];
      if (blocks.length < 2) return;
      const i = Math.floor(rng() * (blocks.length - 1));
      const tmp = blocks[i];
      blocks[i] = blocks[i + 1];
      blocks[i + 1] = tmp;
    },
  },
  {
    name: 'write-then-restore',
    apply(model, rng) {
      // 对照组：改完再改回去，源哈希不变 → 必须报 fresh，一条叶子都不许重算。
      const target = pick(rng, allBlocks(model));
      const before = JSON.stringify(target.block);
      target.block.gist = '临时改动 ' + Math.floor(rng() * 1000);
      target.block.gist = JSON.parse(before).gist;
    },
  },
];

// ============================================================
// 字节口径
// ============================================================

function bytesOf(serialized) {
  const parts = [Buffer.from(JSON.stringify(serialized.manifest), 'utf8')];
  for (const name of store.SEGMENT_NAMES) {
    parts.push(Buffer.from(name, 'utf8'));
    parts.push(Buffer.from(serialized.segments[name]));
  }
  return Buffer.concat(parts);
}

function assertSameAsFull(context, incremental, full) {
  const incrementalBytes = bytesOf(store.serializeState(incremental));
  const fullBytes = bytesOf(store.serializeState(full));
  assert.ok(incrementalBytes.equals(fullBytes),
    context + ': 增量与全量的序列化字节不同（' + incrementalBytes.length + ' vs ' + fullBytes.length + ' 字节）');
  assert.strictEqual(incremental.graphRoot, full.graphRoot, context + ': graphRoot 不同');
  assert.strictEqual(incremental.leafCount, full.leafCount, context + ': leafCount 不同');
  assert.deepStrictEqual(store.graphOf(incremental), store.graphOf(full), context + ': 节点/边集合不同');
  assert.strictEqual(incremental.danglingEdges, full.danglingEdges, context + ': 悬空边计数不同');
}

// ============================================================
// 属性测试
// ============================================================

test('incremental == full, byte for byte, across 500 random mutation sequences', () => {
  const seen = new Map();
  let steps = 0;
  let freshControls = 0;

  for (let i = 0; i < SEQUENCES; i++) {
    const rng = mulberry32(SEED + i * 7919);
    const model = baseModel();
    let sources = renderModel(model);
    let state = store.buildState(sources, derive);

    const stepCount = 1 + Math.floor(rng() * 6);
    for (let s = 0; s < stepCount; s++) {
      const operator = OPERATORS[Math.floor(rng() * OPERATORS.length)];
      const before = JSON.stringify(renderModel(model));
      operator.apply(model, rng);
      const after = renderModel(model);
      const context = 'seed=' + SEED + ' seq=' + i + ' step=' + s + ' op=' + operator.name;

      seen.set(operator.name, (seen.get(operator.name) || 0) + 1);
      steps++;

      const incremental = store.updateState(after, derive, state);
      const full = store.buildState(after, derive);
      assertSameAsFull(context, incremental, full);

      if (before === JSON.stringify(after)) {
        // 内容没变（写入后还原）：必须报 fresh，且不许重算任何叶子。
        freshControls++;
        assert.strictEqual(incremental.rebuild.status, 'fresh', context + ': 哈希未变却报了重建');
        assert.deepStrictEqual(incremental.rebuild.rebuiltNodeIds, [], context + ': 哈希未变却重算了叶子');
        assert.deepStrictEqual(incremental.rebuild.dirtySources, [], context + ': 哈希未变却标了脏源');
      }

      state = incremental;
      sources = after;
    }
  }

  assert.strictEqual(seen.size, OPERATORS.length,
    '12 类算子必须都被抽到，实际只抽到：' + JSON.stringify([...seen.keys()]));
  assert.ok(steps >= SEQUENCES, '至少 ' + SEQUENCES + ' 步，实际 ' + steps);
  assert.ok(freshControls > 0, '「写入后还原」对照组必须真的被抽到，否则这条锁是空的');
  console.log('  incremental: ' + SEQUENCES + ' 组序列 / ' + steps + ' 步 / ' + freshControls
    + ' 次 fresh 对照；算子分布 ' + JSON.stringify(Object.fromEntries(seen)));
});

test('incremental == full when a source is removed, renamed or emptied', () => {
  const rng = mulberry32(SEED ^ 0x5eed);
  const model = baseModel();
  const sources = renderModel(model);
  let state = store.buildState(sources, derive);

  const variants = [
    (s) => { delete s['adr-01.md']; },
    (s) => { delete s['preferences.md']; },
    (s) => { s['log.md'] = ''; },
    (s) => { s['adr-01.md'] = s['adr-01.md'] + '\n'; },
    (s) => { const body = s['log.md']; s['log-renamed.md'] = body; delete s['log.md']; },
    (s) => { s['zz-extra.md'] = '## T900 · 外来源\ntags: arch\naffects: src/a.js\n'; },
  ];

  for (let round = 0; round < 40; round++) {
    const mutate = variants[Math.floor(rng() * variants.length)];
    const next = Object.assign({}, renderModel(model));
    mutate(next);
    const incremental = store.updateState(next, derive, state);
    const full = store.buildState(next, derive);
    assertSameAsFull('structural round=' + round, incremental, full);
    state = incremental;
  }
});

test('incremental == full when every source changes at once', () => {
  const model = baseModel();
  let state = store.buildState(renderModel(model), derive);
  for (let round = 0; round < 30; round++) {
    for (const name of Object.keys(model)) {
      for (const block of model[name]) block.gist = block.gist + ' #' + round;
    }
    const next = renderModel(model);
    const incremental = store.updateState(next, derive, state);
    const full = store.buildState(next, derive);
    assertSameAsFull('all-sources round=' + round, incremental, full);
    state = incremental;
  }
});

// ============================================================
// 缓存损坏 fuzz
// ============================================================

const KNOWN_CACHE_CODES = new Set([
  'E_CACHE_MISSING', 'E_CACHE_VERSION', 'E_CACHE_TRUNCATED', 'E_CACHE_CORRUPT',
]);

function cloneSerialized(serialized) {
  return {
    manifest: JSON.parse(JSON.stringify(serialized.manifest)),
    segments: Object.fromEntries(store.SEGMENT_NAMES.map((name) => [name, Buffer.from(serialized.segments[name])])),
  };
}

/** 把 manifest 里某个 segment 的 length / crc32 改成与实际字节一致 —— "看起来合法"的损坏。 */
function refitManifest(serialized, name) {
  const buffer = serialized.segments[name];
  serialized.manifest.segments[name] = { length: buffer.length, crc32: store.crc32(buffer) };
}

const CORRUPTIONS = [
  {
    name: 'truncate-segment',
    apply(serialized, rng) {
      const name = pick(rng, store.SEGMENT_NAMES);
      const buffer = serialized.segments[name];
      if (buffer.length === 0) return;
      serialized.segments[name] = buffer.slice(0, Math.floor(rng() * buffer.length));
    },
  },
  {
    name: 'truncate-and-refit',
    apply(serialized, rng) {
      // 最难的一种：长度与 CRC 都对得上，只有内容少了。必须靠结构/叶子自洽抓出来。
      const name = pick(rng, store.SEGMENT_NAMES);
      const buffer = serialized.segments[name];
      if (buffer.length <= 1) return;
      serialized.segments[name] = buffer.slice(0, 1 + Math.floor(rng() * (buffer.length - 1)));
      refitManifest(serialized, name);
    },
  },
  {
    name: 'bit-flip',
    apply(serialized, rng) {
      const name = pick(rng, store.SEGMENT_NAMES);
      const buffer = Buffer.from(serialized.segments[name]);
      if (buffer.length === 0) return;
      const at = Math.floor(rng() * buffer.length);
      buffer[at] = buffer[at] ^ (1 << Math.floor(rng() * 8));
      serialized.segments[name] = buffer;
    },
  },
  {
    name: 'bit-flip-and-refit',
    apply(serialized, rng) {
      const name = pick(rng, store.SEGMENT_NAMES);
      const buffer = Buffer.from(serialized.segments[name]);
      if (buffer.length === 0) return;
      const at = Math.floor(rng() * buffer.length);
      buffer[at] = buffer[at] ^ (1 << Math.floor(rng() * 8));
      serialized.segments[name] = buffer;
      refitManifest(serialized, name);
    },
  },
  {
    name: 'version-replacement',
    apply(serialized, rng) {
      const field = pick(rng, ['schema', 'canonicalization', 'graphSchema']);
      serialized.manifest[field] = field === 'schema' ? 'graph-store/v0' : 'tampered/v0';
    },
  },
  {
    name: 'segment-table-shift',
    apply(serialized, rng) {
      // 段表错位：把两个 segment 的字节对调（manifest 的 length / crc 都不动）。
      const names = store.SEGMENT_NAMES.slice();
      const i = Math.floor(rng() * names.length);
      const j = (i + 1 + Math.floor(rng() * (names.length - 1))) % names.length;
      const tmp = serialized.segments[names[i]];
      serialized.segments[names[i]] = serialized.segments[names[j]];
      serialized.segments[names[j]] = tmp;
    },
  },
  {
    name: 'segment-table-shift-and-refit',
    apply(serialized, rng) {
      const names = store.SEGMENT_NAMES.slice();
      const i = Math.floor(rng() * names.length);
      const j = (i + 1 + Math.floor(rng() * (names.length - 1))) % names.length;
      const tmp = serialized.segments[names[i]];
      serialized.segments[names[i]] = serialized.segments[names[j]];
      serialized.segments[names[j]] = tmp;
      refitManifest(serialized, names[i]);
      refitManifest(serialized, names[j]);
    },
  },
  {
    name: 'drop-segment',
    apply(serialized, rng) {
      delete serialized.segments[pick(rng, store.SEGMENT_NAMES)];
    },
  },
  {
    name: 'empty-segment',
    apply(serialized, rng) {
      const name = pick(rng, store.SEGMENT_NAMES);
      serialized.segments[name] = Buffer.alloc(0);
      refitManifest(serialized, name);
    },
  },
  {
    name: 'manifest-length-lie',
    apply(serialized, rng) {
      const name = pick(rng, store.SEGMENT_NAMES);
      serialized.manifest.segments[name].length += 1 + Math.floor(rng() * 8);
    },
  },
  {
    name: 'manifest-crc-lie',
    apply(serialized, rng) {
      const name = pick(rng, store.SEGMENT_NAMES);
      serialized.manifest.segments[name].crc32 = (serialized.manifest.segments[name].crc32 + 1) >>> 0;
    },
  },
  {
    name: 'manifest-count-lie',
    apply(serialized, rng) {
      const field = pick(rng, ['nodeCount', 'edgeCount', 'leafCount', 'danglingEdges']);
      serialized.manifest[field] = serialized.manifest[field] + 1;
    },
  },
  {
    name: 'manifest-root-lie',
    apply(serialized) {
      serialized.manifest.graphRoot = 'sha256:' + '0'.repeat(64);
    },
  },
  {
    name: 'append-garbage',
    apply(serialized, rng) {
      const name = pick(rng, store.SEGMENT_NAMES);
      serialized.segments[name] = Buffer.concat([serialized.segments[name], Buffer.from([Math.floor(rng() * 256)])]);
      refitManifest(serialized, name);
    },
  },
];

test('corruption fuzz: a damaged cache is either refused cleanly, or loads into a state that deep verification rejects', () => {
  const model = baseModel();
  const sources = renderModel(model);
  const state = store.buildState(sources, derive);
  const pristine = store.serializeState(state);
  const pristineBytes = bytesOf(pristine);
  const pristineRoot = state.graphRoot;

  const outcomes = { refused: 0, intact: 0, inconsistent: 0 };
  const codes = new Map();
  const perOperator = new Map();

  for (let i = 0; i < FUZZ_ROUNDS; i++) {
    const rng = mulberry32(SEED + 0xc0ffee + i * 104729);
    const corruption = CORRUPTIONS[Math.floor(rng() * CORRUPTIONS.length)];
    const damaged = cloneSerialized(pristine);
    corruption.apply(damaged, rng);
    perOperator.set(corruption.name, (perOperator.get(corruption.name) || 0) + 1);
    const context = 'seed=' + SEED + ' round=' + i + ' corruption=' + corruption.name;

    let loaded = null;
    let error = null;
    try {
      loaded = store.deserializeState(damaged);
    } catch (e) {
      error = e;
    }

    if (error) {
      // 必须是干净的拒绝：StoreError + 已知码。不是 TypeError / RangeError 那种崩溃。
      assert.ok(error.code, context + ': 拒绝时必须带错误码，实际是 ' + error.name + ' / ' + error.message);
      assert.ok(KNOWN_CACHE_CODES.has(error.code),
        context + ': 未知错误码 ' + error.code + '（' + error.message + '）');
      outcomes.refused++;
      codes.set(error.code, (codes.get(error.code) || 0) + 1);
      continue;
    }

    // 读路径只验「段 crc32 + 结构可解析 + 叶表与根咬合」，不再逐节点复算叶子（a 档，
    // 见 docs/GRAPH-VERIFICATION.md）。所以「没拒绝」有两种可能，必须分开判：
    //   (a) 真的完好 —— 深验通过，重序列化逐字节相同；
    //   (b) CRC / 结构 / 根都对得上，但节点内容与叶表不再咬合 —— 深验必须报错，
    //       并且**写缓存必须拒绝**（写时验证）。这一档是 a 档显式接受的代价。
    const report = store.verifyDeep(loaded);
    if (!report.ok) {
      outcomes.inconsistent++;
      let writeError = null;
      try {
        store.serializeState(loaded);
      } catch (e) {
        writeError = e;
      }
      assert.ok(writeError && writeError.code === 'E_CACHE_INCONSISTENT',
        context + ': 深验失败的状态必须拒绝写回缓存，实际 ' + (writeError ? writeError.code : '没有报错'));
      continue;
    }

    // 深验通过 = 这份缓存自洽，那就必须与原状态完全一致。
    const reBytes = bytesOf(store.serializeState(loaded));
    assert.ok(reBytes.equals(pristineBytes),
      context + ': 损坏没被拒绝，但返回的状态与原状态字节不同（返回了错误结果）');
    assert.strictEqual(loaded.graphRoot, pristineRoot, context + ': 损坏没被拒绝，但图根变了');
    assert.deepStrictEqual(store.graphOf(loaded), store.graphOf(state), context + ': 损坏没被拒绝，但图变了');
    outcomes.intact++;
  }

  assert.strictEqual(perOperator.size, CORRUPTIONS.length,
    '所有损坏算子都必须被抽到，实际：' + JSON.stringify([...perOperator.keys()]));
  assert.ok(outcomes.refused > 0, '必须真的有拒绝发生，否则这条锁是空的');
  console.log('  fuzz: ' + FUZZ_ROUNDS + ' 轮 → 拒绝 ' + outcomes.refused + ' / 原样通过 ' + outcomes.intact
    + ' / 读进来但深验不通过 ' + outcomes.inconsistent
    + '；错误码 ' + JSON.stringify(Object.fromEntries(codes)));
});

test('corruption fuzz: a damaged cache never yields a graph that merely looks plausible', () => {
  // 专门盯"crc 通过但结构不自洽"这一类：把叶子段整段换成另一张图的叶子段，
  // 长度与 crc 都重算过。必须拒绝，不能返回一张根对不上的图。
  const model = baseModel();
  const state = store.buildState(renderModel(model), derive);
  const pristine = store.serializeState(state);

  const other = baseModel();
  other['log.md'].push(makeBlock('T999', '另一张图', { tags: ['arch'], affects: ['src/zz.js'] }));
  const otherState = store.buildState(renderModel(other), derive);
  const otherSerialized = store.serializeState(otherState);

  const damaged = cloneSerialized(pristine);
  damaged.segments['leaves.bin'] = Buffer.from(otherSerialized.segments['leaves.bin']);
  refitManifest(damaged, 'leaves.bin');

  let error = null;
  try {
    store.deserializeState(damaged);
  } catch (e) {
    error = e;
  }
  assert.ok(error, '叶子段被换成另一张图的叶子段时必须拒绝，不能返回一张根对不上的图');
  assert.ok(KNOWN_CACHE_CODES.has(error.code), '未知错误码 ' + error.code);

  // 同理：deps.json 换成另一张图的依赖表。
  const damagedDeps = cloneSerialized(pristine);
  damagedDeps.segments['deps.json'] = Buffer.from(otherSerialized.segments['deps.json']);
  refitManifest(damagedDeps, 'deps.json');
  let depsError = null;
  try {
    store.deserializeState(damagedDeps);
  } catch (e) {
    depsError = e;
  }
  if (!depsError) {
    // 依赖表不影响图本身，所以不拒绝是允许的 —— 但结果必须仍然逐字节等于原状态。
    assert.ok(bytesOf(store.serializeState(store.deserializeState(damagedDeps))).equals(bytesOf(pristine)),
      'deps 段被替换后若不拒绝，返回的状态必须仍与原状态逐字节一致');
  }
});
