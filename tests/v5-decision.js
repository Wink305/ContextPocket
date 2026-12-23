'use strict';

/**
 * 4.0 M0：node-graph/v5 与 canonicalization 的决策测试（D3）。
 *
 * 结论（已由本套件锁定）：
 *   - v5 新增的枚举值进入 shared/graph-primitives.js 的枚举校验路径，因此 v5 必须使用
 *     canonicalization/v3；canonicalization/v2 冻结为 v4 专用；
 *   - 值编码规则不变：declared 边在 v4/v2 与 v5/v3 下逐字节相同；
 *   - 旧回执按 (graphSchema, canonicalization) 查冻结 profile 验证，不重算、不迁移。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assert, test, ROOT } = require('./harness');

const prim = require(path.join(ROOT, 'shared', 'graph-primitives'));
const receipt = require(path.join(ROOT, 'shared', 'graph-receipt'));
const profiles = require(path.join(__dirname, 'spikes', 'v5-profile'));

const V5_VECTORS = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'canonicalization', 'v5-golden-vectors.json'), 'utf8'));
const V4_V2_RECEIPT = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'receipts', 'v4-v2-compat.json'), 'utf8'));

function sha256Of(buffer) {
  return 'sha256:' + crypto.createHash('sha256').update(buffer).digest('hex');
}

function expectCanonError(fn, code) {
  assert.throws(fn, (e) => e && e.code === code, 'expected ' + code);
}

test('v5 decision: v5 enum values stay rejected by the frozen v4/v2 profile', () => {
  // M3 起主线声明 v5/v3；v4/v2 作为冻结 profile 保留给旧回执与旧图。
  assert.strictEqual(prim.GRAPH_SCHEMA, 'node-graph/v5');
  assert.strictEqual(prim.CANONICALIZATION_VERSION, 'canonicalization/v3');

  const v4 = prim.V4_PROFILE;
  // 这些值若被 v2 接受，就说明枚举不在规范化校验路径里；实际全部被 E_CANON_ENUM 拒绝。
  expectCanonError(() => prim.canonicalNodeBytesWithProfile({ id: 'conflict:x', type: 'Conflict' }, v4), 'E_CANON_ENUM');
  expectCanonError(() => prim.canonicalEdgeBytesWithProfile({ from: 'a', to: 'b', type: 'conflicts-with' }, v4), 'E_CANON_ENUM');
  for (const status of ['open', 'resolved', 'dismissed']) {
    expectCanonError(() => prim.canonicalNodeBytesWithProfile({ id: 'x', type: 'Event', status }, v4), 'E_CANON_ENUM');
  }
  expectCanonError(() => prim.canonicalNodeBytesWithProfile({ id: 'x', type: 'Event', evidenceStrength: 'unknown' }, v4), 'E_CANON_ENUM');

  // 反证：v4 已有的 declared 边与 superseded 状态在 v2 下是合法的。
  assert.ok(prim.canonicalEdgeBytesWithProfile({ from: 'a', to: 'b', type: 'declared' }, v4).length > 0);
  assert.ok(prim.canonicalNodeBytesWithProfile({ id: 'x', type: 'Event', status: 'superseded' }, v4).length > 0);

  // 主线 v5/v3 接受同一组 v5 枚举。
  assert.ok(prim.canonicalNodeBytes({ id: 'conflict:x', type: 'Conflict', status: 'open', evidenceStrength: 'unknown' }).length > 0);
  assert.ok(prim.canonicalEdgeBytes({ from: 'a', to: 'b', type: 'conflicts-with' }).length > 0);
});

test('v5 decision: v3 profile accepts v5 enums while value encoding stays identical to v2', () => {
  const profile = profiles.V5_PROFILE;
  assert.strictEqual(profile.graphSchema, 'node-graph/v5');
  assert.strictEqual(profile.canonicalization, 'canonicalization/v3');

  const conflict = profiles.canonicalNodeBytesWithProfile({
    id: 'conflict:0123456789abcdef', type: 'Conflict', status: 'open', evidenceStrength: 'weak',
  }, profile);
  assert.strictEqual(conflict[0], 0x06, 'object tag unchanged');
  // 仍然是 14 字段的节点记录：0x06 0x1f <uint32LE 14> 0x1f
  assert.ok(conflict.toString('hex').startsWith('061f0e0000001f'));

  const conflictEdge = profiles.canonicalEdgeBytesWithProfile({
    from: 'conflict:0123456789abcdef', to: 'claim:alpha', type: 'conflicts-with', basis: 'detected', evidenceStrength: 'weak',
  }, profile);
  // 仍然是 13 字段的边记录：0x06 0x1f <uint32LE 13> 0x1f
  assert.ok(conflictEdge.toString('hex').startsWith('061f0d0000001f'));

  assert.ok(profiles.canonicalNodeBytesWithProfile({
    id: 'claim:imported', type: 'Claim', evidenceStrength: 'unknown',
  }, profile).length > 0);
  for (const status of ['open', 'resolved', 'dismissed']) {
    assert.ok(profiles.canonicalNodeBytesWithProfile({
      id: 'conflict:0123456789abcdef', type: 'Conflict', status,
    }, profile).length > 0);
  }

  // 值编码不变：同一条 declared 边在 v4/v2 与 v5/v3 下逐字节相同。
  const declared = { from: 'test:run_fixture/0123456789abcdef', to: 'claim:alpha', type: 'declared', basis: 'declared-verification', evidenceStrength: 'weak' };
  const v4Bytes = prim.canonicalEdgeBytes(declared);
  const v5Bytes = profiles.canonicalEdgeBytesWithProfile(declared, profile);
  assert.ok(v4Bytes.equals(v5Bytes), 'declared edge must be byte-identical across v4/v2 and v5/v3');

  // 未知字段与浮点仍被拒绝，profile 只换枚举表，不放宽值编码。
  expectCanonError(() => profiles.canonicalNodeBytesWithProfile({
    id: 'conflict:x', type: 'Conflict', pocket: 'api',
  }, profile), 'E_CANON_UNKNOWN_FIELD');
  expectCanonError(() => profiles.canonicalNodeBytesWithProfile({
    id: 'conflict:x', type: 'Conflict', recordedAt: 1.5,
  }, profile), 'E_CANON_TIME');
});

test('v5 decision: frozen v5 golden vectors reproduce byte-for-byte', () => {
  assert.strictEqual(V5_VECTORS.canonicalization, 'canonicalization/v3');
  assert.strictEqual(V5_VECTORS.graphSchema, 'node-graph/v5');
  assert.strictEqual(V5_VECTORS.v4Canonicalization, 'canonicalization/v2');
  assert.strictEqual(V5_VECTORS.v4GraphSchema, 'node-graph/v4');
  assert.ok(V5_VECTORS.vectors.length >= 4);

  const names = V5_VECTORS.vectors.map((v) => v.name);
  for (const required of ['conflict-node-open', 'conflicts-with-edge', 'unknown-strength-node', 'declared-edge-parity']) {
    assert.ok(names.indexOf(required) !== -1, 'missing v5 golden vector ' + required);
  }

  for (const vector of V5_VECTORS.vectors) {
    const bytes = vector.kind === 'node'
      ? profiles.canonicalNodeBytesWithProfile(vector.input, profiles.V5_PROFILE)
      : profiles.canonicalEdgeBytesWithProfile(vector.input, profiles.V5_PROFILE);
    assert.strictEqual(bytes.length, vector.expectedLength, vector.name + ' length drifted');
    assert.strictEqual(sha256Of(bytes), vector.expectedSha256, vector.name + ' sha256 drifted');
    if (vector.expectedHex) assert.strictEqual(bytes.toString('hex'), vector.expectedHex, vector.name + ' hex drifted');
    if (vector.v4ParitySha256) {
      const v4 = vector.kind === 'node'
        ? prim.canonicalNodeBytes(vector.input)
        : prim.canonicalEdgeBytes(vector.input);
      assert.strictEqual(sha256Of(v4), vector.v4ParitySha256, vector.name + ' v4 parity drifted');
    }
  }
});

test('v5 decision: profile dispatch is keyed by (graphSchema, canonicalization)', () => {
  assert.strictEqual(profiles.profileFor('node-graph/v4', 'canonicalization/v2').graphSchema, 'node-graph/v4');
  assert.strictEqual(profiles.profileFor('node-graph/v5', 'canonicalization/v3').graphSchema, 'node-graph/v5');

  // 交叉组合与未知版本一律拒绝，不做「向下兼容」猜测。
  assert.strictEqual(profiles.profileFor('node-graph/v5', 'canonicalization/v2'), null);
  assert.strictEqual(profiles.profileFor('node-graph/v4', 'canonicalization/v3'), null);
  assert.strictEqual(profiles.profileFor('node-graph/v6', 'canonicalization/v3'), null);

  const oldReceipt = V4_V2_RECEIPT.receipt;
  const dispatched = profiles.verifyReceiptProfile(oldReceipt);
  assert.strictEqual(dispatched.ok, true, 'v4/v2 receipt must resolve to the frozen v4/v2 profile');
  assert.strictEqual(dispatched.profile.canonicalization, 'canonicalization/v2');

  const mismatched = profiles.verifyReceiptProfile(Object.assign({}, oldReceipt, { canonicalization: 'canonicalization/v3' }));
  assert.strictEqual(mismatched.ok, false);
  assert.strictEqual(mismatched.code, 'E_PROFILE_MISMATCH');
  const badProjection = profiles.verifyReceiptProfile(Object.assign({}, oldReceipt, { projectionVersion: 'node-graph/v5' }));
  assert.strictEqual(badProjection.ok, false);
  assert.strictEqual(badProjection.code, 'E_PROFILE_MISMATCH');
});

test('v5 decision: frozen v4/v2 receipt fixture still verifies offline and rejects tampering', () => {
  assert.strictEqual(V4_V2_RECEIPT.graphSchema, 'node-graph/v4');
  assert.strictEqual(V4_V2_RECEIPT.canonicalization, 'canonicalization/v2');
  const frozen = V4_V2_RECEIPT.receipt;
  assert.strictEqual(frozen.v, 2);
  assert.strictEqual(frozen.canonicalization, 'canonicalization/v2');
  assert.strictEqual(frozen.graphSchema, 'node-graph/v4');
  assert.strictEqual(frozen.projectionVersion, 'node-graph/v4');

  const verified = receipt.verifyReceipt(frozen);
  assert.strictEqual(verified.ok, true, 'frozen v4/v2 receipt must stay verifiable: ' + (verified.reason || ''));
  assert.strictEqual(verified.v, 2);
  assert.strictEqual(verified.proofResults.length, frozen.proofs.length);
  assert.ok(verified.proofResults.every((entry) => entry.ok), 'every frozen proof must verify');

  // 篡改证明路径或节点标签必须失败，而不是被静默接受。
  const tampered = JSON.parse(JSON.stringify(frozen));
  tampered.proofs[0].siblings[0] = 'sha256:' + '0'.repeat(64);
  const tamperedResult = receipt.verifyReceipt(tampered);
  assert.strictEqual(tamperedResult.ok, false);
  assert.strictEqual(tamperedResult.code, 'E_RECEIPT_PROOF_INVALID');

  const wrongNode = receipt.verifyReceipt(frozen, { proofNodeIds: ['event:T1', 'claim:alpha', 'claim:absent'] });
  assert.strictEqual(wrongNode.ok, false);
  assert.strictEqual(wrongNode.code, 'E_RECEIPT_PROOF_NODE_MISMATCH');
});
