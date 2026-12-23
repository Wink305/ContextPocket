'use strict';

/**
 * ContextPocket — 证明工件（3.8 P0 探针 · 第 4 步）
 *
 * 原语层（shared/graph-primitives.js）已经能算叶哈希、Merkle 根与证明。
 * 这一层负责把证明变成**可携带、可离线验证的工件**：
 *
 *   - `buildInclusionProof` / `buildExclusionProof` 从一份图产出工件；
 *   - `verifyProofArtifact` 只吃 `graphRoot` + 工件 + `nodeId`，不碰图、不碰口袋、
 *     不碰时钟、不碰正文 —— 这就是「证明验证可离线重放」的意思；
 *   - 工件带 `canonicalization` 与 `graphSchema`，跨版本时明确拒绝，而不是把
 *     另一套编码算出来的根当成同一个根比。
 *
 * 工件里**不含任何正文**：`node.claim` 的内容、节点 label 都不进来。
 * 回执只需要证明「这个 id 在 / 不在这张图里」，不需要把图搬过去。
 *
 * 零新增运行时依赖（不变量 3）：只 require 项目内的 graph-primitives。
 * 尚未接入主线。
 */

const {
  CANONICALIZATION_VERSION,
  GRAPH_SCHEMA,
  profileFor,
  resolveProfile,
  buildLeaves,
  merkleRoot,
  inclusionProof,
  exclusionProof,
  verifyProof,
  compareNodeId,
} = require('./graph-primitives');

const PROOF_SCHEMA = 'graph-proof/v1';

class ProofError extends Error {
  constructor(code, message, detail) {
    super(code + ': ' + message);
    this.name = 'ProofError';
    this.code = code;
    this.detail = detail || null;
  }
}

function proofError(code, message, detail) {
  throw new ProofError(code, message, detail);
}

function leavesOf(graph, profile) {
  const nodes = Array.isArray(graph) ? graph : (graph && graph.nodes) || [];
  const edges = Array.isArray(graph) ? [] : (graph && graph.edges) || [];
  return buildLeaves(nodes, edges, profile);
}

function rootOfLeaves(leaves) {
  return merkleRoot(leaves.map((leaf) => leaf.hash));
}

function artifactBase(kind, nodeId, root, leafCount, profile) {
  const resolved = resolveProfile(profile);
  return {
    schema: PROOF_SCHEMA,
    canonicalization: resolved.canonicalization,
    graphSchema: resolved.graphSchema,
    kind,
    nodeId,
    root,
    leafCount,
  };
}

/**
 * 包含证明工件：证明 `nodeId` 这片叶子在根为 `root` 的图里。
 *
 * @param {{nodes: object[], edges: object[]}|object[]} graph
 * @param {string} nodeId
 * @returns {object} 可 JSON 序列化、可离线验证的工件
 */
function buildInclusionProof(graph, nodeId, profile) {
  const resolved = resolveProfile(profile);
  const leaves = leavesOf(graph, resolved);
  const proof = inclusionProof(leaves, nodeId);
  return Object.assign(artifactBase('inclusion', nodeId, proof.root, leaves.length, resolved), {
    index: proof.index,
    leafHash: proof.leafHash,
    siblings: proof.siblings,
  });
}

/**
 * 非包含证明工件：证明 `nodeId` **不**在根为 `root` 的图里。
 *
 * @param {{nodes: object[], edges: object[]}|object[]} graph
 * @param {string} nodeId
 * @returns {object}
 */
function buildExclusionProof(graph, nodeId, profile) {
  const resolved = resolveProfile(profile);
  const leaves = leavesOf(graph, resolved);
  const proof = exclusionProof(leaves, nodeId);
  return Object.assign(artifactBase('exclusion', nodeId, proof.root, leaves.length, resolved), {
    predecessor: proof.predecessor,
    successor: proof.successor,
  });
}

/**
 * 离线验证一份工件。
 *
 * 只依赖工件自身与传入的 `graphRoot`：不读图、不读口袋、不用时钟。
 * `node.claim` 的正文永远不参与 —— 证明回答的是「在不在」，不是「说了什么」。
 *
 * `options.leafCount` 是**调用方**声明的期望叶子数：工件里的 `leafCount` 只是元数据，
 * 证明本身不绑定它（同样的路径对 6 片和 7 片叶子都成立），所以必须由调用方给出
 * 期望值来比对 —— 否则一份被改过 `leafCount` 的工件仍然会「验证通过」。
 *
 * @param {object} artifact
 * @param {string} graphRoot `sha256:<64 hex>`
 * @param {string} [nodeId] 传了就必须与工件里的 nodeId 一致
 * @param {{leafCount?: number}} [options]
 * @returns {{ok: boolean, reason?: string, code?: string}}
 */
function verifyProofArtifact(artifact, graphRoot, nodeId, options) {
  if (!artifact || typeof artifact !== 'object') {
    return { ok: false, code: 'E_PROOF_MALFORMED', reason: 'artifact is not an object' };
  }
  if (artifact.schema !== PROOF_SCHEMA) {
    return { ok: false, code: 'E_PROOF_VERSION', reason: 'artifact schema is ' + JSON.stringify(artifact.schema) };
  }
  // 按 (graphSchema, canonicalization) 查冻结 profile；交叉组合与未知版本拒绝。
  if (!profileFor(artifact.graphSchema, artifact.canonicalization)) {
    return {
      ok: false,
      code: 'E_PROOF_VERSION',
      reason: 'no frozen profile for (' + JSON.stringify(artifact.graphSchema)
        + ', ' + JSON.stringify(artifact.canonicalization) + ')',
    };
  }
  if (typeof graphRoot !== 'string' || artifact.root !== graphRoot) {
    return {
      ok: false,
      code: 'E_PROOF_ROOT_MISMATCH',
      reason: 'artifact is for root ' + JSON.stringify(artifact.root)
        + ', caller asked about ' + JSON.stringify(graphRoot),
    };
  }
  if (nodeId !== undefined && artifact.nodeId !== nodeId) {
    return {
      ok: false,
      code: 'E_PROOF_NODE_MISMATCH',
      reason: 'artifact is about ' + JSON.stringify(artifact.nodeId)
        + ', caller asked about ' + JSON.stringify(nodeId),
    };
  }
  if (typeof artifact.leafCount !== 'number' || !Number.isInteger(artifact.leafCount) || artifact.leafCount < 0) {
    return { ok: false, code: 'E_PROOF_MALFORMED', reason: 'leafCount must be a non-negative integer' };
  }
  const expectedLeafCount = options && options.leafCount;
  if (expectedLeafCount !== undefined && expectedLeafCount !== artifact.leafCount) {
    return {
      ok: false,
      code: 'E_PROOF_LEAF_COUNT_MISMATCH',
      reason: 'artifact claims ' + artifact.leafCount + ' leaves, caller expected ' + expectedLeafCount,
    };
  }

  const proof = artifact.kind === 'inclusion'
    ? {
      kind: 'inclusion',
      nodeId: artifact.nodeId,
      index: artifact.index,
      leafHash: artifact.leafHash,
      siblings: artifact.siblings,
      root: artifact.root,
    }
    : artifact.kind === 'exclusion'
      ? {
        kind: 'exclusion',
        nodeId: artifact.nodeId,
        predecessor: artifact.predecessor,
        successor: artifact.successor,
        root: artifact.root,
      }
      : null;
  if (!proof) {
    return { ok: false, code: 'E_PROOF_MALFORMED', reason: 'unknown proof kind ' + JSON.stringify(artifact.kind) };
  }

  if (proof.kind === 'inclusion') {
    // 索引必须落在声明的叶子数之内，否则证明描述的是另一棵树。
    if (proof.index >= artifact.leafCount) {
      return { ok: false, code: 'E_PROOF_MALFORMED', reason: 'index is outside the declared leaf count' };
    }
    // 证明路径长度必须与树高一致：2^depth >= leafCount。
    const expectedDepth = artifact.leafCount <= 1 ? 0 : Math.ceil(Math.log2(artifact.leafCount));
    if (proof.siblings.length !== expectedDepth) {
      return {
        ok: false,
        code: 'E_PROOF_MALFORMED',
        reason: 'sibling path has ' + proof.siblings.length + ' entries, tree of '
          + artifact.leafCount + ' leaves needs ' + expectedDepth,
      };
    }
  }

  const ok = verifyProof(proof, graphRoot);
  if (!ok) return { ok: false, code: 'E_PROOF_INVALID', reason: 'proof does not reduce to the root' };
  return { ok: true };
}

/**
 * 一次产出一批包含证明 —— 回执 v2 用它。
 *
 * @param {{nodes: object[], edges: object[]}} graph
 * @param {string[]} nodeIds
 * @returns {{root: string, leafCount: number, proofs: object[]}}
 */
function buildProofBatch(graph, nodeIds, profile) {
  const resolved = resolveProfile(profile);
  const leaves = leavesOf(graph, resolved);
  const root = rootOfLeaves(leaves);
  const proofs = (nodeIds || []).map((nodeId) => {
    const present = leaves.some((leaf) => compareNodeId(leaf.id, nodeId) === 0);
    return present ? buildInclusionProof(graph, nodeId, resolved) : buildExclusionProof(graph, nodeId, resolved);
  });
  return { root, leafCount: leaves.length, proofs };
}

/**
 * 图根 + 叶子数（回执 v2 只需要这两样）。
 */
function graphRootOf(graph, profile) {
  const leaves = leavesOf(graph, profile);
  return { root: rootOfLeaves(leaves), leafCount: leaves.length };
}

module.exports = {
  PROOF_SCHEMA,
  ProofError,
  buildInclusionProof,
  buildExclusionProof,
  buildProofBatch,
  verifyProofArtifact,
  graphRootOf,
};
