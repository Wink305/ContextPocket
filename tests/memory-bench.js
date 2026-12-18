'use strict';

/**
 * MemoryBench（3.9 P0，确定性黄金任务，进主套件）
 *
 * 度量的不是“回答像不像”，而是上下文供给的六个硬指标：
 *   1. 必需证据召回（硬约束 / 当前决策 / 直接证据）；
 *   2. 禁止证据混入（被 Supersedes 取代的旧决策文本不得混进任何区块）；
 *   3. 引用完整率（每条可引用内容都有可校验的 source-anchor/v1，且哈希对得上快照）；
 *   4. 冗余（锚定文本去重率；同一内容不得重复出现）；
 *   5. 预算（硬约束永不裁剪；裁掉的逐条进 omissions 且带 anchor）；
 *   6. 失效（源变一个字节后旧 capsule 的展开必须先报 STALE_CAPSULE）。
 *
 * 夹具固定在 makeLinkedPocket + 固定 🔒 红线；任何指标掉线都是回归，不靠模型打分。
 */

const fs = require('fs');
const path = require('path');
const { assert, test, makeLinkedPocket } = require('./harness');

const ROOT = path.join(__dirname, '..');
const capsuleMod = require(path.join(ROOT, 'lib', 'context-capsule'));
const { buildContextPack } = require(path.join(ROOT, 'lib', 'context-pack'));
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));

const LONG_RED_LINE = '> 这条红线写得很长，用来把字节预算吃掉，确保后续区块必须被裁剪进 omissions 而不是静默消失。';

function addRedLines(pocketDir, entries) {
  const file = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
  const blocks = entries.map((entry, index) => [
    '## 🔒 T' + (index + 1) + ' · ' + entry.gist,
    entry.body,
  ].join('\n'));
  fs.writeFileSync(file, base + '\n\n' + blocks.join('\n\n') + '\n', 'utf8');
}

function allAnchoredItems(capsule) {
  const out = [];
  for (const block of capsuleMod.ANCHORED_BLOCKS) {
    for (const item of capsule[block] || []) out.push({ block: block, item: item });
  }
  return out;
}

function textOf(item) {
  if (!item) return '';
  if (typeof item.text === 'string') return item.text;
  if (typeof item.what === 'string') return item.what;
  if (typeof item.path === 'string') return item.path;
  return '';
}

function totalCost(capsule) {
  let bytes = 0;
  for (const block of ['hardConstraints', 'directEvidence', 'decisions', 'testsAndFiles', 'conflicts', 'gaps']) {
    for (const item of capsule[block] || []) {
      const cost = item.cost || { bytes: Buffer.byteLength(String(item.path || item.what || ''), 'utf8') };
      bytes += Number(cost.bytes) || 0;
    }
  }
  return bytes;
}

test('memory-bench: deterministic golden task meets recall, forbidden and citation gates', () => {
  const { pocketDir } = makeLinkedPocket('memory-bench-golden');
  addRedLines(pocketDir, [{ gist: '零依赖', body: '> 不得引入运行时依赖，只用 Node 内置模块' }]);
  const capsule = capsuleMod.buildCapsule(pocketDir, '倒排索引', {
    backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
  });
  assert.deepStrictEqual(capsuleMod.validateCapsule(capsule), [], 'golden capsule must validate');

  // 1) 必需证据召回：硬约束 / 当前决策 / 直接证据三类都必须命中。
  const hardTexts = capsule.hardConstraints.map(textOf);
  const decisionTexts = capsule.decisions.map(textOf);
  const evidenceTexts = capsule.directEvidence.map(textOf);
  const requiredChecks = [
    hardTexts.some((text) => text.indexOf('不得引入运行时依赖') !== -1),
    decisionTexts.some((text) => text.indexOf('图扩展保留倒排') !== -1),
    evidenceTexts.some((text) => text.indexOf('倒排索引') !== -1),
  ];
  const requiredRecall = requiredChecks.filter(Boolean).length / requiredChecks.length;
  assert.strictEqual(requiredRecall, 1, '必需证据召回必须是 1.0');

  // 2) 禁止证据混入：被 ADR-2 Supersedes 的 ADR-1 正文不得出现在任何区块。
  const forbidden = ['倒排，零依赖'];
  const allTexts = allAnchoredItems(capsule).map((entry) => textOf(entry.item));
  const forbiddenLeaks = forbidden.reduce((count, needle) => (
    count + allTexts.filter((text) => text.indexOf(needle) !== -1).length
  ), 0);
  assert.strictEqual(forbiddenLeaks, 0, '被取代的旧决策不得混入任何区块');

  // 3) 引用完整率：锚点合法、文件在快照里、sourceHash 与快照一致。
  const snapshot = createSnapshot(pocketDir);
  const sourceHashes = new Map(snapshot.sources.map((source) => [source.path, source.sha256]));
  let anchored = 0;
  let validCitations = 0;
  for (const entry of allAnchoredItems(capsule)) {
    anchored++;
    const anchor = entry.item && entry.item.anchor;
    if (!anchor) continue;
    const errors = capsuleMod.validateAnchor(anchor);
    if (errors.length !== 0) continue;
    if (anchor.pocket !== path.basename(pocketDir)) continue;
    if (sourceHashes.get(anchor.file) !== anchor.sourceHash) continue;
    validCitations++;
  }
  const citationCompleteness = anchored === 0 ? 0 : validCitations / anchored;
  assert.strictEqual(citationCompleteness, 1, '每条可引用内容都必须有可校验锚点');

  // 4) 冗余：固定夹具的锚定文本必须 100% 唯一（重复内容占比 0）。
  const normalized = allTexts.map((text) => text.trim()).filter(Boolean);
  const uniqueRatio = normalized.length === 0 ? 1 : new Set(normalized).size / normalized.length;
  assert.strictEqual(uniqueRatio, 1, '固定夹具不应出现重复锚定文本');
});

test('memory-bench: tight budget keeps hard constraints and records omissions; stale snapshot is refused', () => {
  const { pocketDir } = makeLinkedPocket('memory-bench-budget');
  addRedLines(pocketDir, [
    { gist: '零依赖', body: LONG_RED_LINE },
    { gist: '不改契约', body: LONG_RED_LINE },
    { gist: '只读', body: LONG_RED_LINE },
  ]);

  const tight = capsuleMod.buildCapsule(pocketDir, '倒排索引', {
    maxBytes: 256,
    backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
  });
  assert.deepStrictEqual(capsuleMod.validateCapsule(tight), []);
  assert.strictEqual(tight.hardConstraints.length, 3, '硬约束一条都不能裁');
  assert.ok(totalCost(tight) > tight.budget.bytes, '该夹具的前提是硬约束自身超预算');
  const budgetOmissions = tight.omissions.filter((item) => item.reason === 'budget');
  assert.ok(budgetOmissions.length > 0, '被裁内容必须逐条可见');
  assert.ok(budgetOmissions.every((item) => item.anchor && capsuleMod.validateAnchor(item.anchor).length === 0),
    '预算遗漏必须带合法 anchor');
  assert.ok(tight.omissions.some((item) => item.reason === 'hard-constraint-over-budget'));
  assert.strictEqual(tight.complete, false);

  const roomy = capsuleMod.buildCapsule(pocketDir, '倒排索引', {
    backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
  });
  const target = { kind: 'gap', index: 0 };
  fs.appendFileSync(path.join(pocketDir, 'log.md'), '\n<!-- memory-bench touched -->\n', 'utf8');
  let staleError = null;
  try {
    capsuleMod.expandCapsule(roomy, target, { pocketDir: pocketDir });
  } catch (error) {
    staleError = error;
  }
  assert.ok(staleError && staleError.code === 'STALE_CAPSULE',
    '源快照变了一个字节，旧 capsule 的展开必须先报 STALE_CAPSULE');
});