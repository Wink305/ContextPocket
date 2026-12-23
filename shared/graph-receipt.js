'use strict';

/**
 * ContextPocket — 回执 v2（3.8 P0 探针 · 第 5 步）
 *
 * 规范件：docs/CANONICALIZATION.md。证明工件：shared/merkle.js。
 *
 * v1 回执（`shared/context-contract.js`）只证明「完整性与漂移」：正文哈希、记忆摘要、
 * git 头、作用域内文件哈希。它**证明不了**「这张图是这张图」—— 验证方只能重新读一遍
 * 口袋再比对，拿不到一份可以离线重放的图身份。
 *
 * v2 追加：
 *   - `v: 2` —— 验证方的分派字段（v1 回执没有这个字段）；
 *   - `graphRoot` + `leafCount` —— 图的 Merkle 根，跨机器可比；
 *   - `proofs[]` —— 若干节点的包含 / 非包含证明，**不含任何正文**；
 *   - `prevReceiptHash` —— 回执链，指向上一份回执的哈希。
 *
 * 追加式：v2 回执保留 v1 的全部字段，块标记仍是 `contextpocket-receipt/v1`（3.6 起的
 * 块格式没变）。所以 `parseCtxpack` / `verifyCtxpack` 读 v2 回执不需要任何改动 ——
 * 验证方按 `v` 字段分派，v1 消费者忽略未知字段继续工作。
 *
 * **已接入主线**（2026-12-09）：`shared/context-contract.js` 的 `compileContract`
 * 在 v1 回执构造完成后调用 `upgradeReceipt`，所以 `.ctxpack.md` 里的内嵌回执带
 * `v: 2` / `graphRoot` / `leafCount` / `proofs`。接线只加了 `graph-receipt.js`
 * 一个文件进 `shared/manifest.json`（`targetsByFile` 为 `["lib", "lang/lib"]`，
 * 不进 `lite/lib`）：`graph-primitives` / `merkle` / `graph-store` 早就在清单里。
 * `prevReceiptHash` 目前恒为 `null` —— 回执账本还没有，链没接。
 */

const {
  CANONICALIZATION_VERSION,
  GRAPH_SCHEMA,
  profileFor,
  canonicalBytes,
  sha256Buffer,
  toDigest,
} = require('./graph-primitives');
const merkle = require('./merkle');

/** 回执块格式（3.6 起未变）。v2 只改块里的 JSON，不改块标记。 */
const RECEIPT_SCHEMA = 'contextpocket-receipt/v1';

/** 验证内核版本。`v` 字段就是它。 */
const RECEIPT_V2 = 2;
const RECEIPT_KERNEL = 'v2';

class ReceiptError extends Error {
  constructor(code, message, detail) {
    super(code + ': ' + message);
    this.name = 'ReceiptError';
    this.code = code;
    this.detail = detail || null;
  }
}

function receiptError(code, message, detail) {
  throw new ReceiptError(code, message, detail);
}

function isReceiptV2(receipt) {
  return Boolean(receipt) && receipt.v === RECEIPT_V2;
}

/**
 * 回执哈希：用于 `prevReceiptHash` 链。
 *
 * 覆盖整份回执，但**剔除 `prevReceiptHash` 本身** —— 链上的一节不能把自己算进去，
 * 否则哈希依赖它自己。浮点出现在回执里会直接报错：身份字节里不允许有浮点。
 *
 * @param {object} receipt
 * @returns {string} `sha256:<64 hex>`
 */
function receiptHash(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    receiptError('E_RECEIPT_MALFORMED', 'receipt must be a plain object');
  }
  const linkless = {};
  for (const key of Object.keys(receipt)) {
    if (key === 'prevReceiptHash') continue;
    linkless[key] = receipt[key];
  }
  return toDigest(sha256Buffer(canonicalBytes(linkless)));
}

/**
 * 把一份 v1 回执升级成 v2：只追加字段，不改、不删 v1 的任何字段。
 *
 * @param {object} receipt v1 回执
 * @param {{graph: object, proofNodeIds?: string[], prevReceiptHash?: string|null}} options
 * @returns {object} v2 回执
 */
function upgradeReceipt(receipt, options) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    receiptError('E_RECEIPT_MALFORMED', 'receipt must be a plain object');
  }
  if (receipt.schema !== RECEIPT_SCHEMA) {
    receiptError('E_RECEIPT_SCHEMA',
      'receipt schema must be ' + RECEIPT_SCHEMA + ', got ' + JSON.stringify(receipt.schema));
  }
  if (isReceiptV2(receipt)) {
    receiptError('E_RECEIPT_ALREADY_V2', 'receipt is already v2');
  }
  const graph = options && options.graph;
  if (!graph || !Array.isArray(graph.nodes)) {
    receiptError('E_RECEIPT_GRAPH', 'upgradeReceipt requires options.graph with a nodes array');
  }

  const info = merkle.graphRootOf(graph);
  const batch = merkle.buildProofBatch(graph, (options && options.proofNodeIds) || []);
  const prev = options && options.prevReceiptHash !== undefined ? options.prevReceiptHash : null;
  if (prev !== null && typeof prev !== 'string') {
    receiptError('E_RECEIPT_PREV', 'prevReceiptHash must be a string or null');
  }

  // 追加式：v1 字段一个都不动。
  return Object.assign({}, receipt, {
    v: RECEIPT_V2,
    kernel: RECEIPT_KERNEL,
    canonicalization: CANONICALIZATION_VERSION,
    projectionVersion: GRAPH_SCHEMA,
    graphSchema: GRAPH_SCHEMA,
    graphRoot: info.root,
    leafCount: info.leafCount,
    proofs: batch.proofs,
    prevReceiptHash: prev,
    // 验证级别：这份根是怎么来的，验证方据此知道**没被证明**的是什么。
    //   constructed       —— 图是本次进程里从源派生的，节点与叶一一对应（按构造成立）
    //   deep              —— 从缓存读进来后做过全量复算（节点→叶→根逐条重算）
    //   segment-crc+root  —— 只验了段 crc32、结构可解析、叶表与根咬合
    //
    // a 档之后「加载即自洽」不再成立（docs/GRAPH-VERIFICATION.md），所以回执必须
    // 把级别写出来 —— 否则拿到 `graphRoot` 的人会以为它已经被证明过一次。
    verification: normalizeVerification(options && options.verification),
  });
}

/** 验证级别：只认三个已知值；不给就是「本次派生」。 */
function normalizeVerification(value) {
  const fallback = { level: 'constructed', nodeLeavesChecked: true };
  if (!value || typeof value !== 'object' || typeof value.level !== 'string') return fallback;
  if (['constructed', 'deep', 'segment-crc+root'].indexOf(value.level) === -1) return fallback;
  return { level: value.level, nodeLeavesChecked: value.nodeLeavesChecked === true };
}

/**
 * 验证 v2 回执里声明的东西。
 *
 * **离线**：只需要回执自身（外加调用方期望的 `graphRoot` / `leafCount` / `proofNodeIds`），
 * 不读图、不读口袋、不用时钟。正文永远不参与。
 *
 * 两条绑定必须由调用方给，验证方自己给不出来：
 *   - `leafCount` —— 它是元数据，证明路径不承诺它；
 *   - `proofNodeIds` —— 证明工件里的 `nodeId` 是未绑定的标签（叶哈希承诺了节点 id，
 *     但离线方没有节点正本，重算不出叶哈希）。不给就只验路径，并如实返回
 *     `proofNodeIdsVerified: false`。
 *
 * @param {object} receipt
 * @param {{graphRoot?: string, leafCount?: number, prevReceiptHash?: string|null,
 *          proofNodeIds?: string[]}} [options]
 * @returns {{ok: boolean, code?: string, reason?: string, proofResults: object[]}}
 */
function verifyReceiptV2(receipt, options = {}) {
  if (!isReceiptV2(receipt)) {
    return { ok: false, code: 'E_RECEIPT_NOT_V2', reason: 'receipt.v is not ' + RECEIPT_V2, proofResults: [] };
  }
  if (receipt.schema !== RECEIPT_SCHEMA) {
    return { ok: false, code: 'E_RECEIPT_SCHEMA', reason: 'receipt schema is ' + JSON.stringify(receipt.schema), proofResults: [] };
  }
  if (receipt.kernel !== RECEIPT_KERNEL) {
    return { ok: false, code: 'E_RECEIPT_KERNEL', reason: 'kernel is ' + JSON.stringify(receipt.kernel), proofResults: [] };
  }
  // 冻结 profile 分派：旧 v4/v2 回执照旧可验，不重算、不迁移；未知组合拒绝。
  const profile = profileFor(receipt.graphSchema, receipt.canonicalization);
  if (!profile) {
    return {
      ok: false,
      code: 'E_RECEIPT_VERSION',
      reason: 'no frozen profile for ' + JSON.stringify(receipt.graphSchema)
        + ' / ' + JSON.stringify(receipt.canonicalization),
      proofResults: [],
    };
  }
  if (receipt.projectionVersion !== profile.graphSchema) {
    return {
      ok: false,
      code: 'E_RECEIPT_VERSION',
      reason: 'receipt projectionVersion ' + JSON.stringify(receipt.projectionVersion)
        + ' does not match graphSchema ' + JSON.stringify(profile.graphSchema),
      proofResults: [],
    };
  }
  if (typeof receipt.graphRoot !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(receipt.graphRoot)) {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'graphRoot must be sha256:<64 hex>', proofResults: [] };
  }
  if (!Number.isInteger(receipt.leafCount) || receipt.leafCount < 0) {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'leafCount must be a non-negative integer', proofResults: [] };
  }
  if (!Array.isArray(receipt.proofs)) {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'proofs must be an array', proofResults: [] };
  }
  if (options.graphRoot !== undefined && options.graphRoot !== receipt.graphRoot) {
    return {
      ok: false,
      code: 'E_RECEIPT_ROOT_MISMATCH',
      reason: 'receipt root is ' + receipt.graphRoot + ', caller expected ' + options.graphRoot,
      proofResults: [],
    };
  }
  if (options.leafCount !== undefined && options.leafCount !== receipt.leafCount) {
    return {
      ok: false,
      code: 'E_RECEIPT_LEAF_COUNT_MISMATCH',
      reason: 'receipt claims ' + receipt.leafCount + ' leaves, caller expected ' + options.leafCount,
      proofResults: [],
    };
  }
  if (options.prevReceiptHash !== undefined && options.prevReceiptHash !== receipt.prevReceiptHash) {
    return {
      ok: false,
      code: 'E_RECEIPT_CHAIN_BROKEN',
      reason: 'receipt links to ' + JSON.stringify(receipt.prevReceiptHash)
        + ', caller expected ' + JSON.stringify(options.prevReceiptHash),
      proofResults: [],
    };
  }

  const expectedIds = options.proofNodeIds === undefined ? null : options.proofNodeIds;
  if (expectedIds !== null) {
    if (!Array.isArray(expectedIds) || expectedIds.length !== receipt.proofs.length) {
      return {
        ok: false,
        code: 'E_RECEIPT_PROOF_NODE_MISMATCH',
        reason: 'caller expects ' + (Array.isArray(expectedIds) ? expectedIds.length : 'an array of')
          + ' proof node ids, receipt carries ' + receipt.proofs.length,
        proofResults: [],
      };
    }
    for (let i = 0; i < expectedIds.length; i++) {
      const got = receipt.proofs[i] && receipt.proofs[i].nodeId;
      if (got !== expectedIds[i]) {
        return {
          ok: false,
          code: 'E_RECEIPT_PROOF_NODE_MISMATCH',
          reason: 'proof ' + i + ' claims node ' + JSON.stringify(got)
            + ', caller expected ' + JSON.stringify(expectedIds[i]),
          proofResults: [],
        };
      }
    }
  }

  // 证明工件里的 `nodeId` 是个**未绑定的标签**：叶哈希确实承诺了节点 id，
  // 但离线验证方拿不到节点正本就重算不出叶哈希，所以"这片叶子是哪一节点"
  // 只能由调用方给期望值来钉住（和 leafCount 同一个道理）。
  // 不给 `options.proofNodeIds` 时仍然逐条验路径，但如实标记未绑定。
  const proofResults = receipt.proofs.map((proof, i) => {
    const expected = expectedIds === null ? (proof && proof.nodeId) : expectedIds[i];
    const result = merkle.verifyProofArtifact(proof, receipt.graphRoot, expected, {
      leafCount: receipt.leafCount,
    });
    return { nodeId: proof && proof.nodeId, kind: proof && proof.kind, ok: result.ok, code: result.code || null, reason: result.reason || null };
  });
  const failed = proofResults.filter((entry) => !entry.ok);
  if (failed.length > 0) {
    return {
      ok: false,
      code: 'E_RECEIPT_PROOF_INVALID',
      reason: failed.length + ' of ' + proofResults.length + ' proofs do not verify',
      proofResults,
    };
  }
  return { ok: true, proofNodeIdsVerified: expectedIds !== null, proofResults };
}

/**
 * v1 回执的结构检查。
 *
 * 只看形状（schema / bodySha256 / snapshotId / memoryDigest / verdict），不查漂移 ——
 * 漂移由 `verifyCtxpack` 负责，它是「当前仓库还是不是那份快照」的判断。
 */
function verifyReceiptV1(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'receipt must be a plain object' };
  }
  if (receipt.schema !== RECEIPT_SCHEMA) {
    return { ok: false, code: 'E_RECEIPT_SCHEMA', reason: 'receipt schema is ' + JSON.stringify(receipt.schema) };
  }
  if (typeof receipt.bodySha256 !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(receipt.bodySha256)) {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'bodySha256 must be sha256:<64 hex>' };
  }
  if (typeof receipt.snapshotId !== 'string' || receipt.snapshotId === '') {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'snapshotId must be a non-empty string' };
  }
  if (typeof receipt.memoryDigest !== 'string' || receipt.memoryDigest === '') {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'memoryDigest must be a non-empty string' };
  }
  if (['GO', 'ASK', 'STOP'].indexOf(receipt.verdict) === -1) {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'verdict must be GO / ASK / STOP' };
  }
  return { ok: true };
}

/**
 * 按 `v` 字段分派验证。
 *
 * v1 回执没有 `v` 字段，因此走 v1 分支；v2 回执（`v: 2`）先过 v1 结构检查
 * （v2 是追加式的，v1 的形状它全都保留），再过 v2 的图身份与证明检查。
 *
 * @param {object} receipt
 * @param {object} [options]
 * @returns {{ok: boolean, v: number, code?: string, reason?: string, proofResults?: object[]}}
 */
/** v2 专属字段：v1 回执里一个都不该有。 */
const V2_ONLY_FIELDS = [
  'graphRoot', 'leafCount', 'proofs', 'prevReceiptHash', 'kernel',
  'canonicalization', 'projectionVersion', 'graphSchema', 'verification',
];

function verifyReceipt(receipt, options = {}) {
  const v1 = verifyReceiptV1(receipt);
  if (!v1.ok) return Object.assign({ v: isReceiptV2(receipt) ? RECEIPT_V2 : 1 }, v1);
  if (!isReceiptV2(receipt)) {
    // 未知版本号不能当 v1 放过去：v2 验证方必须拒绝它不认识的内核。
    if (receipt.v !== undefined && receipt.v !== 1) {
      return {
        ok: false,
        v: receipt.v,
        code: 'E_RECEIPT_VERSION',
        reason: 'unknown receipt version ' + JSON.stringify(receipt.v),
      };
    }
    // 降级攻击：把 `v: 2` 抹成 v1，图身份与证明就会被整段跳过。
    // 带着 v2 专属字段却不声明 v2 的回执是自相矛盾的，必须拒绝。
    const orphans = V2_ONLY_FIELDS.filter((key) => Object.prototype.hasOwnProperty.call(receipt, key));
    if (orphans.length > 0) {
      return {
        ok: false,
        v: 1,
        code: 'E_RECEIPT_DOWNGRADE',
        reason: 'receipt declares no v2 but carries v2-only fields: ' + orphans.join(', '),
      };
    }
    return { ok: true, v: 1 };
  }
  const v2 = verifyReceiptV2(receipt, options);
  return Object.assign({ v: RECEIPT_V2 }, v2);
}

module.exports = {
  RECEIPT_SCHEMA,
  RECEIPT_V2,
  RECEIPT_KERNEL,
  ReceiptError,
  isReceiptV2,
  receiptHash,
  upgradeReceipt,
  verifyReceipt,
  verifyReceiptV1,
  verifyReceiptV2,
};
