'use strict';

/**
 * graph-dedupe/v1（3.10 §7）：确定性分词 + MinHash(128) + LSH(16×8) + 精确复核
 *
 * 锁死：
 *   - 分词规则（CJK 单字、ASCII 段、下划线、固定停用词）与不随机；
 *   - merge / downgrade / mark-conflict 三档提案；
 *   - 数字不一致或否定不一致时绝不提议 merge；
 *   - 相同输入 → 相同提案集合与相同顺序；批准前不写盘（纯函数，需审批）。
 */

const path = require('path');
const { assert, test, ROOT } = require('./harness');

const dedupe = require(path.join(ROOT, 'lib', 'dedupe'));

function claimNode(id, label) {
  return { id, type: 'Claim', label, status: 'active' };
}

function findProposal(result, leftId, rightId) {
  return result.proposals.find((p) => p.left.id === leftId && p.right.id === rightId);
}

const TEXT = {
  ident: 'cache must be invalidated after deploy',
  identPunct: 'Cache must be invalidated after deploy.',
  down1: 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu',
  down2: 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda sigma tau',
  num1: 'timeout limit is 30 seconds for the cache refresh policy in production environments',
  num2: 'timeout limit is 60 seconds for the cache refresh policy in production environments',
  neg1: 'snapshot restore requires manual approval before rollout',
  neg2: 'snapshot restore never requires manual approval before rollout',
  unrelated: 'zebra quantum migration checklist',
};

function pairsGraph() {
  return {
    nodes: [
      claimNode('claim:a-ident-1', TEXT.ident),
      claimNode('claim:b-ident-2', TEXT.identPunct),
      claimNode('claim:c-down-1', TEXT.down1),
      claimNode('claim:d-down-2', TEXT.down2),
      claimNode('claim:e-num-1', TEXT.num1),
      claimNode('claim:f-num-2', TEXT.num2),
      claimNode('claim:g-neg-1', TEXT.neg1),
      claimNode('claim:h-neg-2', TEXT.neg2),
      claimNode('claim:z-unrelated', TEXT.unrelated),
    ],
    edges: [],
  };
}

test('dedupe: tokenizer splits CJK into single chars, keeps ascii/underscore tokens, lowercases and drops stopwords', () => {
  const tokens = dedupe.tokenize('The cache_strategy 的缓存策略，Alpha_1!');
  assert.ok(tokens.includes('cache_strategy'), 'underscore stays inside a token');
  assert.ok(tokens.includes('alpha_1'));
  assert.ok(tokens.includes('alpha') === false, 'underscored token must not be split');
  for (const ch of ['缓', '存', '策', '略']) assert.ok(tokens.includes(ch), 'CJK char ' + ch + ' must be its own token');
  assert.ok(!tokens.includes('the') && !tokens.includes('的'));
  assert.deepStrictEqual(dedupe.tokenize('   '), []);
  assert.strictEqual(dedupe.normalizeForCompare(' Cache  must\tbe '), 'cache must be');
  assert.strictEqual(dedupe.normalizeForCompare('Cache must be.'), 'cache must be');
});

test('dedupe: MinHash signatures and band keys are fixed-shape and deterministic', () => {
  const tokens = dedupe.tokenSet(TEXT.ident);
  const a = dedupe.minhashSignature(tokens);
  const b = dedupe.minhashSignature(tokens);
  assert.strictEqual(a.length, 128);
  assert.deepStrictEqual(a, b, 'no randomness allowed');
  assert.strictEqual(dedupe.bandKeys(a).length, 16);
  const empty = dedupe.minhashSignature([]);
  assert.strictEqual(empty.length, 128);
  assert.ok(dedupe.jaccard(['a', 'b'], ['b', 'c']) === 1 / 3);
  assert.strictEqual(dedupe.jaccard([], []), 0);
});

test('dedupe: proposals classify merge / downgrade / mark-conflict and never merge over differing numbers or negation', () => {
  const result = dedupe.dedupeProposals(pairsGraph());
  assert.strictEqual(result.schema, 'graph-dedupe/v1');
  assert.strictEqual(result.readOnly, true);
  assert.strictEqual(result.derived, true);
  assert.deepStrictEqual(result.params, { k: 128, bands: 16, rows: 8, candidateJaccard: 0.5, mergeJaccard: 0.8 });

  const exact = findProposal(result, 'claim:a-ident-1', 'claim:b-ident-2');
  assert.ok(exact, 'identical normalized text must be proposed for merge');
  assert.strictEqual(exact.action, 'merge');
  assert.strictEqual(exact.exact, true);
  assert.strictEqual(exact.jaccard, 1);

  const downgrade = findProposal(result, 'claim:c-down-1', 'claim:d-down-2');
  assert.ok(downgrade, 'high-overlap non-identical pair must be caught by LSH');
  assert.strictEqual(downgrade.action, 'downgrade');
  assert.strictEqual(downgrade.exact, false);
  assert.ok(downgrade.jaccard >= 0.5 && downgrade.jaccard < 0.8);

  const numbers = findProposal(result, 'claim:e-num-1', 'claim:f-num-2');
  assert.ok(numbers, 'number-differing pair must be caught');
  assert.strictEqual(numbers.action, 'mark-conflict');
  assert.ok(numbers.reason.includes('numbers'));

  const negation = findProposal(result, 'claim:g-neg-1', 'claim:h-neg-2');
  assert.ok(negation, 'negation-differing pair must be caught');
  assert.strictEqual(negation.action, 'mark-conflict');
  assert.ok(negation.reason.includes('negation'));

  assert.strictEqual(result.proposals.length, 4, 'unrelated item must not produce proposals');
  assert.strictEqual(result.counts.items, 9);
  assert.strictEqual(result.counts.merge, 1);
  assert.strictEqual(result.counts.downgrade, 1);
  assert.strictEqual(result.counts['mark-conflict'], 2);
  for (const proposal of result.proposals) {
    assert.strictEqual(proposal.schema, 'dedupe-proposal/v1');
    assert.match(proposal.id, /^dd:[0-9a-f]{16}$/);
    assert.strictEqual(proposal.requiresApproval, true, 'proposals never auto-apply');
    assert.ok(proposal.left.id < proposal.right.id, 'pair is ordered deterministically');
  }
});

test('dedupe: same input => identical proposals and order regardless of node order; empty graph is fine', () => {
  const forward = dedupe.dedupeProposals(pairsGraph());
  const reversedGraph = pairsGraph();
  reversedGraph.nodes.reverse();
  const reversed = dedupe.dedupeProposals(reversedGraph);
  assert.deepStrictEqual(reversed, forward, 'proposal set and order must be stable');

  const empty = dedupe.dedupeProposals({ nodes: [], edges: [] });
  assert.deepStrictEqual(empty.proposals, []);
  assert.strictEqual(empty.counts.items, 0);
  assert.strictEqual(empty.counts.total, 0);
});

test('dedupe: knowledge (K) notes participate alongside claims, with their own node type', () => {
  const graph = {
    nodes: [
      claimNode('claim:k-1', '索引写入必须先落盘再返回'),
      { id: 'event:k:K1', type: 'Event', label: '索引写入必须先落盘再返回。', provenance: { legacyType: 'K', legacyId: 'k:K1' } },
    ],
    edges: [],
  };
  const result = dedupe.dedupeProposals(graph);
  assert.strictEqual(result.proposals.length, 1);
  const proposal = result.proposals[0];
  assert.strictEqual(proposal.action, 'merge');
  assert.strictEqual(proposal.exact, true, 'trailing full-width punctuation is normalized away');
  assert.strictEqual(proposal.left.type, 'Claim');
  assert.strictEqual(proposal.right.type, 'Knowledge');
  assert.strictEqual(result.counts.items, 2);
});