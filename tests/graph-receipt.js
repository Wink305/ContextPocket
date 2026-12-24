'use strict';

/**
 * 3.8 P0 探针 · 第 5 步：回执 v2。
 *
 * 三件事必须同时成立，缺一条这层就没意义：
 *   1. v2 是**追加式**的 —— v1 的字段一个不动，块标记仍是 `contextpocket-receipt/v1`；
 *   2. **v1 继续可验证** —— 真实 `parseCtxpack` / `verifyCtxpack` 读 v2 回执不改一行代码；
 *   3. v2 带来的图身份是**离线**的 —— 只靠回执自身验证，不读图、不读口袋、不用时钟。
 *
 * 3.8 起 `compileContract` 直接出 v2 回执，所以这份套件先用 `v1Of()` 把回执
 * 还原成 3.6 的形状，再测「v1 升级成 v2」。这不是绕路：**追加式要证明的正是
 * 一份真实的 v1 升级后不多不少**，而 3.8 之后现场已经造不出 v1 了。
 */

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, ROOT } = require('./harness');

const receipt = require(path.join(ROOT, 'shared', 'graph-receipt'));
const merkle = require(path.join(ROOT, 'shared', 'merkle'));
const prim = require(path.join(ROOT, 'shared', 'graph-primitives'));
const proofPacket = require(path.join(ROOT, 'shared', 'proof-packet'));
const proofVerify = require(path.join(ROOT, 'shared', 'proof-verify'));
const { buildContract } = require(path.join(ROOT, 'lib', 'context-pack'));
const {
  parseCtxpack, verifyCtxpack, renderCtxpack,
} = require(path.join(ROOT, 'lib', 'context-contract'));
const { createSnapshot } = require(path.join(ROOT, 'lib', 'memory-snapshot'));
const { buildNodeGraph } = require(path.join(ROOT, 'lib', 'node-graph'));

const { RECEIPT_SCHEMA, RECEIPT_V2, RECEIPT_KERNEL } = receipt;

/** 起一个真实口袋 + 真实 v1 契约 + 真实 node-graph/v5 图。 */
function realContract(name, task) {
  const { pocketDir, projectDir } = makePocket(name);
  const snapshot = createSnapshot(pocketDir, { projectDir });
  const graph = buildNodeGraph(pocketDir, { snapshot });
  const contract = buildContract(pocketDir, task, { snapshot, graph });
  return { pocketDir, projectDir, graph, contract };
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/** v2 相对 v1 追加的字段。删掉它们，剩下的就是 3.6 写出的那份回执。 */
const V2_ONLY_KEYS = ['v', 'kernel', 'canonicalization', 'projectionVersion', 'graphSchema',
  'graphRoot', 'leafCount', 'proofs', 'prevReceiptHash', 'verification'];

function v1Of(contract) {
  const v1 = clone(contract.receipt);
  for (const key of V2_ONLY_KEYS) delete v1[key];
  return v1;
}

test('receipt v2: upgrade is append-only — no v1 field is dropped, renamed or reordered away', () => {
  const { contract, graph } = realContract('receipt-append', '初版索引');
  const v1 = v1Of(contract);
  const v2 = receipt.upgradeReceipt(v1, { graph, proofNodeIds: [] });

  // v1 的每个键都必须还在，值逐字相同。
  for (const key of Object.keys(v1)) {
    assert.ok(Object.prototype.hasOwnProperty.call(v2, key), 'v2 丢了 v1 字段 ' + key);
    assert.deepStrictEqual(v2[key], v1[key], 'v2 改了 v1 字段 ' + key);
  }
  // v1 的键顺序必须保持为前缀：追加式不是"重新排一遍"。
  assert.deepStrictEqual(Object.keys(v2).slice(0, Object.keys(v1).length), Object.keys(v1));
  // v1 的键集合里不该出现 v2 专属字段（否则就不是"v1 没有 v 字段"了）。
  assert.strictEqual(v1.v, undefined);
  assert.strictEqual(v1.graphRoot, undefined);

  assert.strictEqual(v2.v, RECEIPT_V2);
  assert.strictEqual(v2.kernel, RECEIPT_KERNEL);
  assert.strictEqual(v2.schema, RECEIPT_SCHEMA);
  assert.strictEqual(v2.canonicalization, prim.CANONICALIZATION_VERSION);
  assert.strictEqual(v2.graphSchema, prim.GRAPH_SCHEMA);
  assert.strictEqual(v2.projectionVersion, prim.GRAPH_SCHEMA);
  assert.strictEqual(v2.prevReceiptHash, null);
});

test('receipt v2: a v2 receipt still parses and verifies through the untouched v1 ctxpack reader', () => {
  const { pocketDir, projectDir, graph, contract } = realContract('receipt-v1-reader', '初版索引');
  const v2 = receipt.upgradeReceipt(v1Of(contract), {
    graph,
    proofNodeIds: graph.nodes.map((node) => node.id).slice(0, 2),
  });
  const file = path.join(projectDir, 'v2.ctxpack.md');
  fs.writeFileSync(file, renderCtxpack(contract.body, v2), 'utf-8');

  // v1 解析器原样读出 v2 回执。
  const parsed = parseCtxpack(fs.readFileSync(file, 'utf-8'));
  assert.strictEqual(parsed.ok, true, 'v1 parseCtxpack 必须能读 v2 回执：' + (parsed.error || ''));
  assert.strictEqual(parsed.receipt.v, RECEIPT_V2);
  assert.strictEqual(parsed.receipt.bodySha256, contract.receipt.bodySha256);

  // v1 验证器原样判它成立 —— 这就是"v1 继续可验证"。
  const verified = verifyCtxpack(pocketDir, file, { projectDir });
  assert.strictEqual(verified.valid, true,
    'v1 verifyCtxpack 必须接受 v2 回执：' + JSON.stringify(verified.reasonCodes) + ' ' + (verified.error || ''));
  assert.strictEqual(verified.verdict, contract.verdict);
  assert.deepStrictEqual(verified.receipt.graphRoot, v2.graphRoot);
});

test('receipt v2: verification dispatches on v — a v1 receipt goes down the v1 lane untouched', () => {
  const { contract } = realContract('receipt-dispatch', '初版索引');
  const v1 = v1Of(contract);

  const result = receipt.verifyReceipt(v1);
  assert.strictEqual(result.ok, true, 'v1 回执必须仍然通过结构检查：' + (result.reason || ''));
  assert.strictEqual(result.v, 1);
  // v1 分支不碰图身份：没有 proofResults。
  assert.strictEqual(result.proofResults, undefined);

  // v1 结构检查照样会拒绝坏形状。
  assert.strictEqual(receipt.verifyReceipt(Object.assign({}, v1, { bodySha256: 'nope' })).ok, false);
  assert.strictEqual(receipt.verifyReceipt(Object.assign({}, v1, { verdict: 'MAYBE' })).ok, false);
  assert.strictEqual(receipt.verifyReceipt(Object.assign({}, v1, { schema: 'x' })).ok, false);
  assert.strictEqual(receipt.verifyReceipt(null).ok, false);
  assert.strictEqual(receipt.verifyReceipt([]).ok, false);
});

test('receipt v2: every proof in the receipt verifies offline against the receipt\'s own root', () => {
  const { graph, contract } = realContract('receipt-proofs', '初版索引');
  const ids = graph.nodes.map((node) => node.id);
  const present = ids.slice(0, 3);
  const absent = ['event:definitely-not-here'];
  const v2 = receipt.upgradeReceipt(v1Of(contract), { graph, proofNodeIds: present.concat(absent) });

  assert.strictEqual(v2.proofs.length, 4);
  assert.deepStrictEqual(v2.proofs.map((p) => p.kind), ['inclusion', 'inclusion', 'inclusion', 'exclusion']);

  const result = receipt.verifyReceipt(v2);
  assert.strictEqual(result.ok, true, '回执自带的证明必须全部通过：' + (result.reason || ''));
  assert.strictEqual(result.v, RECEIPT_V2);
  assert.strictEqual(result.proofResults.length, 4);
  for (const entry of result.proofResults) {
    assert.strictEqual(entry.ok, true, '证明失败：' + JSON.stringify(entry));
    assert.strictEqual(entry.code, null);
  }

  // 离线：只给回执自身 + 期望根就够了，不需要图、不需要口袋。
  const info = merkle.graphRootOf(graph);
  assert.strictEqual(v2.graphRoot, info.root);
  assert.strictEqual(v2.leafCount, info.leafCount);
  assert.strictEqual(receipt.verifyReceipt(v2, { graphRoot: info.root, leafCount: info.leafCount }).ok, true);
});

test('receipt v2: a receipt for another root, another leaf count or a broken chain is refused', () => {
  const { graph, contract } = realContract('receipt-mismatch', '初版索引');
  const v2 = receipt.upgradeReceipt(v1Of(contract), { graph, proofNodeIds: [] });

  const wrongRoot = receipt.verifyReceipt(v2, { graphRoot: 'sha256:' + '0'.repeat(64) });
  assert.strictEqual(wrongRoot.ok, false);
  assert.strictEqual(wrongRoot.code, 'E_RECEIPT_ROOT_MISMATCH');

  const wrongCount = receipt.verifyReceipt(v2, { leafCount: v2.leafCount + 1 });
  assert.strictEqual(wrongCount.ok, false);
  assert.strictEqual(wrongCount.code, 'E_RECEIPT_LEAF_COUNT_MISMATCH');

  const brokenChain = receipt.verifyReceipt(v2, { prevReceiptHash: 'sha256:' + '1'.repeat(64) });
  assert.strictEqual(brokenChain.ok, false);
  assert.strictEqual(brokenChain.code, 'E_RECEIPT_CHAIN_BROKEN');

  // 对得上就放行。
  assert.strictEqual(receipt.verifyReceipt(v2, { prevReceiptHash: null }).ok, true);
});

test('receipt v2: tampering with any v2 field is caught, not silently accepted', () => {
  const { graph, contract } = realContract('receipt-tamper', '初版索引');
  const good = receipt.upgradeReceipt(v1Of(contract), {
    graph,
    proofNodeIds: graph.nodes.map((node) => node.id).slice(0, 2),
  });
  const boundIds = good.proofs.map((proof) => proof.nodeId);
  assert.strictEqual(receipt.verifyReceipt(good, { proofNodeIds: boundIds }).ok, true);

  const tamperings = [
    ['graphRoot', (r) => { r.graphRoot = 'sha256:' + '2'.repeat(64); }, 'E_RECEIPT_PROOF_INVALID'],
    ['leafCount', (r) => { r.leafCount = r.leafCount + 1; }, 'E_RECEIPT_PROOF_INVALID'],
    ['proof.leafHash', (r) => { r.proofs[0].leafHash = 'sha256:' + '3'.repeat(64); }, 'E_RECEIPT_PROOF_INVALID'],
    ['proof.sibling', (r) => { r.proofs[0].siblings[0] = 'sha256:' + '4'.repeat(64); }, 'E_RECEIPT_PROOF_INVALID'],
    ['proof.kind', (r) => { r.proofs[0].kind = 'exclusion'; }, 'E_RECEIPT_PROOF_INVALID'],
    // nodeId 是未绑定标签：只有调用方给了期望值，偷换才会被抓。
    ['proof.nodeId', (r) => { r.proofs[0].nodeId = 'event:swapped'; }, 'E_RECEIPT_PROOF_NODE_MISMATCH'],
    ['canonicalization', (r) => { r.canonicalization = 'canonicalization/v0'; }, 'E_RECEIPT_VERSION'],
    ['graphSchema', (r) => { r.graphSchema = 'node-graph/v2'; }, 'E_RECEIPT_VERSION'],
    ['projectionVersion', (r) => { r.projectionVersion = 'node-graph/v2'; }, 'E_RECEIPT_VERSION'],
    ['kernel', (r) => { r.kernel = 'v1'; }, 'E_RECEIPT_KERNEL'],
    ['schema', (r) => { r.schema = 'contextpocket-receipt/v2'; }, 'E_RECEIPT_SCHEMA'],
    ['v', (r) => { r.v = 1; }, 'E_RECEIPT_DOWNGRADE'],
    ['v-unknown', (r) => { r.v = 3; }, 'E_RECEIPT_VERSION'],
    ['bodySha256', (r) => { r.bodySha256 = 'tampered'; }, 'E_RECEIPT_MALFORMED'],
    ['proofs-not-array', (r) => { r.proofs = {}; }, 'E_RECEIPT_MALFORMED'],
    ['graphRoot-shape', (r) => { r.graphRoot = 'sha256:xyz'; }, 'E_RECEIPT_MALFORMED'],
    ['leafCount-shape', (r) => { r.leafCount = -1; }, 'E_RECEIPT_MALFORMED'],
  ];

  for (const [name, tamper, expectedCode] of tamperings) {
    const broken = clone(good);
    tamper(broken);
    const result = receipt.verifyReceipt(broken, { proofNodeIds: boundIds });
    assert.strictEqual(result.ok, false, '篡改必须被抓：' + name);
    if (expectedCode) {
      assert.strictEqual(result.code, expectedCode,
        name + ' 期望 ' + expectedCode + '，实际 ' + result.code + ' / ' + (result.reason || ''));
    }
  }

  // 不给期望 id 时：路径照样逐条验，但必须如实标出"标签未绑定"，不能装作验过了。
  const unbound = receipt.verifyReceipt(good);
  assert.strictEqual(unbound.ok, true);
  assert.strictEqual(unbound.proofNodeIdsVerified, false);
  assert.strictEqual(receipt.verifyReceipt(good, { proofNodeIds: boundIds }).proofNodeIdsVerified, true);
  // 期望数组长度对不上也是错，不能按前缀蒙混过去。
  assert.strictEqual(receipt.verifyReceipt(good, { proofNodeIds: boundIds.slice(1) }).code,
    'E_RECEIPT_PROOF_NODE_MISMATCH');
  assert.strictEqual(receipt.verifyReceipt(good, { proofNodeIds: 'nope' }).code,
    'E_RECEIPT_PROOF_NODE_MISMATCH');
});

test('receipt v2: prevReceiptHash chains receipts, and receiptHash excludes the link itself', () => {
  const { graph, contract } = realContract('receipt-chain', '初版索引');
  const first = receipt.upgradeReceipt(v1Of(contract), { graph, proofNodeIds: [] });
  const firstHash = receipt.receiptHash(first);
  assert.ok(/^sha256:[0-9a-f]{64}$/.test(firstHash));

  // 链上的一节不能把自己算进去：改 prevReceiptHash 不改变自己的哈希。
  const relinked = Object.assign({}, first, { prevReceiptHash: 'sha256:' + '5'.repeat(64) });
  assert.strictEqual(receipt.receiptHash(relinked), firstHash);

  // 但任何别的字段变了，哈希必须变。
  const edited = Object.assign({}, first, { graphRoot: 'sha256:' + '6'.repeat(64) });
  assert.notStrictEqual(receipt.receiptHash(edited), firstHash);

  const second = receipt.upgradeReceipt(v1Of(contract), { graph, proofNodeIds: [], prevReceiptHash: firstHash });
  assert.strictEqual(second.prevReceiptHash, firstHash);
  assert.strictEqual(receipt.verifyReceipt(second, { prevReceiptHash: firstHash }).ok, true);
  assert.strictEqual(receipt.verifyReceipt(second, { prevReceiptHash: null }).ok, false);

  // 同一份回执算两次，逐字相同。
  assert.strictEqual(receipt.receiptHash(second), receipt.receiptHash(clone(second)));
});

test('receipt v2: the receipt carries no body text — proofs are identity, not content', () => {
  const { graph, contract } = realContract('receipt-no-body', '初版索引');
  const v2 = receipt.upgradeReceipt(v1Of(contract), {
    graph,
    proofNodeIds: graph.nodes.map((node) => node.id),
  });

  const proofsText = JSON.stringify(v2.proofs);
  for (const forbidden of ['label', 'provenance', 'contentHash', 'legacyId', 'evidenceStrength']) {
    assert.strictEqual(proofsText.indexOf(forbidden), -1, '证明工件里不该出现 ' + forbidden);
  }
  // 证明只回答"在不在"，所以一个非包含证明也要能立得住。
  const absent = receipt.upgradeReceipt(v1Of(contract), { graph, proofNodeIds: ['event:nope'] });
  assert.strictEqual(absent.proofs[0].kind, 'exclusion');
  assert.strictEqual(receipt.verifyReceipt(absent).ok, true);
});

test('receipt v2: the same snapshot and graph produce a byte-identical v2 receipt', () => {
  const { graph, contract } = realContract('receipt-stable', '初版索引');
  const ids = graph.nodes.map((node) => node.id);
  const a = receipt.upgradeReceipt(v1Of(contract), { graph, proofNodeIds: ids });
  const b = receipt.upgradeReceipt(v1Of(contract), { graph, proofNodeIds: ids });
  assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
  assert.strictEqual(receipt.receiptHash(a), receipt.receiptHash(b));

  // 图变了，根必须变（否则"图身份"就是假的）。
  const fewer = Object.assign({}, graph, { nodes: graph.nodes.slice(1), edges: [] });
  const c = receipt.upgradeReceipt(v1Of(contract), { graph: fewer, proofNodeIds: [] });
  assert.notStrictEqual(c.graphRoot, a.graphRoot);
  assert.strictEqual(c.leafCount, a.leafCount - 1);
});

test('receipt v2: upgradeReceipt refuses bad input instead of guessing', () => {
  const { graph, contract } = realContract('receipt-bad-input', '初版索引');
  const v1 = v1Of(contract);

  const throws = (fn) => {
    try { fn(); return null; } catch (e) { return e.code || e.message; }
  };

  assert.strictEqual(throws(() => receipt.upgradeReceipt(null, { graph })), 'E_RECEIPT_MALFORMED');
  assert.strictEqual(throws(() => receipt.upgradeReceipt([], { graph })), 'E_RECEIPT_MALFORMED');
  assert.strictEqual(throws(() => receipt.upgradeReceipt(v1, {})), 'E_RECEIPT_GRAPH');
  assert.strictEqual(throws(() => receipt.upgradeReceipt(v1, { graph: {} })), 'E_RECEIPT_GRAPH');
  assert.strictEqual(throws(() => receipt.upgradeReceipt(v1, { graph, prevReceiptHash: 7 })), 'E_RECEIPT_PREV');
  assert.strictEqual(
    throws(() => receipt.upgradeReceipt(Object.assign({}, v1, { schema: 'other' }), { graph })),
    'E_RECEIPT_SCHEMA');
  // 已经是 v2 的不能再升一次：否则会静默覆盖 proofs / prevReceiptHash。
  const v2 = receipt.upgradeReceipt(v1, { graph, proofNodeIds: [] });
  assert.strictEqual(throws(() => receipt.upgradeReceipt(v2, { graph })), 'E_RECEIPT_ALREADY_V2');

  // 未知字段不报错：追加式契约要求消费者容忍未知字段，验证方也一样。
  const withExtra = receipt.upgradeReceipt(Object.assign({}, v1, { futureField: 'x' }), { graph, proofNodeIds: [] });
  assert.strictEqual(withExtra.futureField, 'x');
  assert.strictEqual(receipt.verifyReceipt(withExtra).ok, true);
});

// ============================================================
// 验证级别（第 4 步：a 档）
// ============================================================

/**
 * 回执必须写清「这个根是怎么验证的」。
 *
 * a 档之后读路径只验段 CRC + 根，不再逐节点复算叶子 —— 「加载即自洽」被显式放弃
 * （docs/GRAPH-VERIFICATION.md）。拿到 `graphRoot` 的人如果不知道级别，会把
 * 「从缓存读出来的根」当成「已经复算过的根」。
 */
test('receipt v2: the verification level is recorded, defaulted and never invented', () => {
  const graph = {
    nodes: [
      { id: 'event:T1', type: 'Event', label: 'a' },
      { id: 'event:T2', type: 'Event', label: 'b' },
    ],
    edges: [],
  };
  const base = { schema: receipt.RECEIPT_SCHEMA, snapshotId: 'sha256:' + '0'.repeat(64), proofs: [] };

  const constructed = receipt.upgradeReceipt(base, { graph });
  assert.deepStrictEqual(constructed.verification, { level: 'constructed', nodeLeavesChecked: true },
    '默认是「本次派生」，因为 upgradeReceipt 拿到的是图对象本身');

  const deep = receipt.upgradeReceipt(base, {
    graph,
    verification: { level: 'deep', nodeLeavesChecked: true },
  });
  assert.deepStrictEqual(deep.verification, { level: 'deep', nodeLeavesChecked: true });

  const loaded = receipt.upgradeReceipt(base, {
    graph,
    verification: { level: 'segment-crc+root', nodeLeavesChecked: false },
  });
  assert.deepStrictEqual(loaded.verification, { level: 'segment-crc+root', nodeLeavesChecked: false });

  // 不认识的级别不许原样透传 —— 回执里出现一个没人认得的级别，比没有级别更糟。
  const bogus = receipt.upgradeReceipt(base, { graph, verification: { level: 'trust-me', nodeLeavesChecked: true } });
  assert.strictEqual(bogus.verification.level, 'constructed');
});

// ============================================================
// M3：冻结 profile 分派（旧 v4/v2 回执仍可验）
// ============================================================

test('receipt v2: frozen v4/v2 receipts still verify while the mainline speaks v5/v3', () => {
  const { graph, contract } = realContract('receipt-profile', '初版索引');
  const ids = graph.nodes.map((node) => node.id).slice(0, 2);
  const main = receipt.upgradeReceipt(v1Of(contract), { graph, proofNodeIds: ids });
  assert.strictEqual(main.graphSchema, 'node-graph/v5');
  assert.strictEqual(main.canonicalization, 'canonicalization/v3');
  assert.strictEqual(main.projectionVersion, 'node-graph/v5');
  const mainResult = receipt.verifyReceipt(main, { proofNodeIds: ids });
  assert.strictEqual(mainResult.ok, true, 'mainline v5/v3 receipt: ' + (mainResult.reason || ''));
  assert.strictEqual(mainResult.v, RECEIPT_V2);

  // 同一张不含 Conflict 节点的图：v4/v2 与 v5/v3 的值编码一致，
  // 把回执头改回冻结 profile 后必须仍按 v4/v2 分派通过（不重算、不迁移）。
  const frozen = clone(main);
  frozen.graphSchema = 'node-graph/v4';
  frozen.projectionVersion = 'node-graph/v4';
  frozen.canonicalization = 'canonicalization/v2';
  assert.strictEqual(frozen.graphRoot, main.graphRoot);
  assert.strictEqual(frozen.leafCount, main.leafCount);
  const frozenResult = receipt.verifyReceipt(frozen, { proofNodeIds: ids });
  assert.strictEqual(frozenResult.ok, true, 'frozen v4/v2 receipt: ' + (frozenResult.reason || ''));
  assert.strictEqual(frozenResult.v, RECEIPT_V2);
  assert.strictEqual(frozenResult.proofResults.length, mainResult.proofResults.length);

  // 未知组合（v4 + v3）不能冒充冻结 profile。
  const mixed = clone(main);
  mixed.graphSchema = 'node-graph/v4';
  mixed.projectionVersion = 'node-graph/v4';
  mixed.canonicalization = 'canonicalization/v3';
  const mixedResult = receipt.verifyReceipt(mixed);
  assert.strictEqual(mixedResult.ok, false);
  assert.strictEqual(mixedResult.code, 'E_RECEIPT_VERSION');

  // projectionVersion 与 graphSchema 不一致同样拒绝。
  const mismatched = clone(frozen);
  mismatched.projectionVersion = 'node-graph/v5';
  assert.strictEqual(receipt.verifyReceipt(mismatched).code, 'E_RECEIPT_VERSION');

  // 篡改冻结回执的根：证明无法通过。
  const tampered = clone(frozen);
  tampered.graphRoot = 'sha256:' + '0'.repeat(64);
  const tamperedResult = receipt.verifyReceipt(tampered);
  assert.strictEqual(tamperedResult.ok, false);
});

// ============================================================
// M5：证明包内嵌回执离线验证与冻结 v4/v2 兼容 profile 回归
// ============================================================

test('receipt v2 (M5): proof-packet offline verifier agrees with graph-receipt on v1 / v2 / frozen v4-v2 dispatch', () => {
  const { graph, contract } = realContract('receipt-m5-dispatch', '初版索引');
  const ids = graph.nodes.map((node) => node.id).slice(0, 2);
  const v1 = v1Of(contract);
  const main = receipt.upgradeReceipt(v1, { graph, proofNodeIds: ids });
  const frozen = clone(main);
  frozen.graphSchema = 'node-graph/v4';
  frozen.projectionVersion = 'node-graph/v4';
  frozen.canonicalization = 'canonicalization/v2';

  assert.strictEqual(receipt.verifyReceipt(v1).ok, true);
  assert.strictEqual(receipt.verifyReceipt(main, { proofNodeIds: ids }).ok, true);
  assert.strictEqual(receipt.verifyReceipt(frozen, { proofNodeIds: ids }).ok, true);

  const built = proofPacket.buildProofPacket({
    graph,
    roots: [graph.nodes[0].id],
    minimize: false,
    receipts: [v1, main, frozen],
    createdAt: '2026-06-15T08:30:00.000Z',
  });
  assert.strictEqual(built.ok, true, JSON.stringify(built));
  assert.strictEqual(built.packet.attestations.receipts.length, 3);
  const verified = proofVerify.verifyProofPacket(built.packet);
  assert.strictEqual(verified.ok, true, JSON.stringify(verified.errors));
  assert.ok(verified.checks.includes('payload'));
  const storedFrozen = built.packet.attestations.receipts.find((r) => r.v === 2 && r.graphSchema === 'node-graph/v4');
  assert.ok(storedFrozen, 'frozen v4/v2 receipt survives packet packing untouched');
  assert.strictEqual(storedFrozen.canonicalization, 'canonicalization/v2');
  assert.strictEqual(storedFrozen.projectionVersion, 'node-graph/v4');

  // 篡改矩阵：graph-receipt 与 proof-verify 两套离线验证器必须同时拒绝（错误码不同，结论一致）。
  const tamperCases = [
    ['v2-wrong-root', Object.assign({}, main, { graphRoot: 'sha256:' + '0'.repeat(64) })],
    ['v2-wrong-leafCount', Object.assign({}, main, { leafCount: main.leafCount + 1 })],
    ['v2-proof-sibling', (() => { const r = clone(main); r.proofs[0].siblings[0] = 'sha256:' + '1'.repeat(64); return r; })()],
    ['v2-kernel-v1', Object.assign({}, main, { kernel: 'v1' })],
    ['v2-unknown-v', Object.assign({}, main, { v: 3 })],
    ['v2-projection-mismatch', Object.assign({}, main, { projectionVersion: 'node-graph/v4' })],
    ['v2-mixed-profile', Object.assign({}, main, { graphSchema: 'node-graph/v4', canonicalization: 'canonicalization/v3', projectionVersion: 'node-graph/v4' })],
    ['frozen-wrong-root', Object.assign({}, frozen, { graphRoot: 'sha256:' + '2'.repeat(64) })],
    ['frozen-mixed-profile', Object.assign({}, frozen, { canonicalization: 'canonicalization/v3' })],
    ['v1-downgrade-with-graphRoot', Object.assign({}, v1, { graphRoot: main.graphRoot })],
    ['v1-bad-verdict', Object.assign({}, v1, { verdict: 'MAYBE' })],
    ['v1-claims-v2-without-fields', Object.assign({}, v1, { v: 2 })],
  ];
  for (const [name, bad] of tamperCases) {
    const g = receipt.verifyReceipt(bad);
    assert.strictEqual(g.ok, false, 'graph-receipt must reject ' + name);
    const b = proofPacket.buildProofPacket({
      graph, roots: [graph.nodes[0].id], minimize: false, receipts: [bad],
      createdAt: '2026-06-15T08:30:00.000Z',
    });
    assert.strictEqual(b.ok, true, 'packet builder stores receipts verbatim: ' + name);
    const p = proofVerify.verifyProofPacket(b.packet);
    assert.strictEqual(p.ok, false, 'proof-verify must reject ' + name);
  }
});

test('receipt v2 (M5): frozen v4/v2 compatibility fixture verifies offline inside proof-packet and tampering is rejected', () => {
  const COMPAT = require('./fixtures/receipts/v4-v2-compat.json');
  const frozen = COMPAT.receipt;
  assert.strictEqual(COMPAT.graphSchema, 'node-graph/v4');
  assert.strictEqual(COMPAT.canonicalization, 'canonicalization/v2');
  const direct = receipt.verifyReceipt(frozen);
  assert.strictEqual(direct.ok, true, JSON.stringify(direct));
  assert.strictEqual(direct.v, RECEIPT_V2);

  const graph = {
    nodes: [{
      id: 'event:T1', type: 'Event', label: 't1', scope: 'pocket', status: 'active',
      evidenceStrength: 'strong', source: 'log.md#T1', provenance: { origin: 'local' },
    }],
    edges: [],
  };
  const buildWith = (receiptDoc) => proofPacket.buildProofPacket({
    graph, roots: ['event:T1'], minimize: false, receipts: [receiptDoc],
    createdAt: '2026-06-15T08:30:00.000Z',
  });
  const built = buildWith(frozen);
  assert.strictEqual(built.ok, true, JSON.stringify(built));
  const okRes = proofVerify.verifyProofPacket(built.packet);
  assert.strictEqual(okRes.ok, true, JSON.stringify(okRes.errors));
  assert.ok(okRes.checks.includes('payload'));

  // v4/v2 冻结 profile 在证明包内同样按 (graphSchema, canonicalization) 分派：混合 profile 拒绝。
  const mixed = clone(frozen);
  mixed.canonicalization = 'canonicalization/v3';
  assert.strictEqual(receipt.verifyReceipt(mixed).ok, false);
  assert.strictEqual(proofVerify.verifyProofPacket(buildWith(mixed).packet).ok, false);

  // 回执证明篡改：两边都拒绝。
  const badProof = clone(frozen);
  badProof.proofs[0].siblings[0] = 'sha256:' + '0'.repeat(64);
  assert.strictEqual(receipt.verifyReceipt(badProof).ok, false);
  const badProofRes = proofVerify.verifyProofPacket(buildWith(badProof).packet);
  assert.strictEqual(badProofRes.ok, false);
  assert.ok(badProofRes.errors.some((e) => e.code === 'PROOF_INVALID'));

  // 根不一致：两边都拒绝。
  const badRoot = clone(frozen);
  badRoot.graphRoot = 'sha256:' + 'f'.repeat(64);
  assert.strictEqual(receipt.verifyReceipt(badRoot).ok, false);
  assert.strictEqual(proofVerify.verifyProofPacket(buildWith(badRoot).packet).ok, false);

  // v1 降级伪装（带 v2 专属字段却不声明 v2）：两边都拒绝。
  const downgraded = clone(frozen);
  delete downgraded.v;
  assert.strictEqual(receipt.verifyReceipt(downgraded).code, 'E_RECEIPT_DOWNGRADE');
  const downgradedRes = proofVerify.verifyProofPacket(buildWith(downgraded).packet);
  assert.strictEqual(downgradedRes.ok, false);
  assert.ok(downgradedRes.errors.some((e) => e.code === 'PROOF_INVALID'));
});
