'use strict';

/**
 * 4.0 M0 spike ⑤：node-graph/v5 与 canonicalization/v3 的冻结 profile 夹具。
 *
 * M3 已把 profile 表并入 shared/graph-primitives.js，本文件降为薄适配层，
 * 保证 M0 的 spike 与决策测试仍从同一个真值源读取枚举与分派逻辑。
 */

const prim = require('../../shared/graph-primitives');

function verifyReceiptProfile(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'receipt must be a plain object' };
  }
  const profile = prim.profileFor(receipt.graphSchema, receipt.canonicalization);
  if (!profile) {
    return {
      ok: false,
      code: 'E_PROFILE_MISMATCH',
      reason: 'no frozen profile for (' + receipt.graphSchema + ', ' + receipt.canonicalization + ')',
    };
  }
  if (receipt.projectionVersion !== undefined && receipt.projectionVersion !== profile.graphSchema) {
    return {
      ok: false,
      code: 'E_PROFILE_MISMATCH',
      reason: 'projectionVersion ' + JSON.stringify(receipt.projectionVersion)
        + ' does not match graphSchema ' + JSON.stringify(profile.graphSchema),
    };
  }
  return { ok: true, profile };
}

module.exports = {
  V4_ENUMS: prim.V4_ENUMS,
  V5_ENUMS: prim.V5_ENUMS,
  V4_PROFILE: prim.V4_PROFILE,
  V5_PROFILE: prim.V5_PROFILE,
  FROZEN_PROFILES: prim.FROZEN_PROFILES,
  profileKey: prim.profileKey,
  profileFor: prim.profileFor,
  canonicalNodeBytesWithProfile: prim.canonicalNodeBytesWithProfile,
  canonicalEdgeBytesWithProfile: prim.canonicalEdgeBytesWithProfile,
  verifyReceiptProfile,
};
