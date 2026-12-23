'use strict';

/**
 * M0 spike ⑤：v5 枚举与 canonicalization 决策的可复跑入口（细节断言在 tests/v5-decision.js）。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');

const ROOT = path.join(__dirname, '..', '..');
const prim = require(path.join(ROOT, 'shared', 'graph-primitives'));
const profiles = require(path.join(__dirname, 'v5-profile'));

const V5_VECTORS = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'tests', 'fixtures', 'canonicalization', 'v5-golden-vectors.json'), 'utf8'));
const V4_RECEIPT = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'tests', 'fixtures', 'receipts', 'v4-v2-compat.json'), 'utf8'));

function sha256Of(buffer) {
  return 'sha256:' + crypto.createHash('sha256').update(buffer).digest('hex');
}

function run() {
  // 冻结的 v4/v2 profile 拒绝 v5 枚举 → 枚举在规范化校验路径内 → v5 必须使用 v3。
  let rejected = 0;
  const v4 = prim.V4_PROFILE;
  for (const fn of [
    () => prim.canonicalNodeBytesWithProfile({ id: 'conflict:x', type: 'Conflict' }, v4),
    () => prim.canonicalEdgeBytesWithProfile({ from: 'a', to: 'b', type: 'conflicts-with' }, v4),
    () => prim.canonicalNodeBytesWithProfile({ id: 'x', type: 'Event', status: 'open' }, v4),
    () => prim.canonicalNodeBytesWithProfile({ id: 'x', type: 'Event', evidenceStrength: 'unknown' }, v4),
  ]) {
    try { fn(); } catch (e) { if (e.code === 'E_CANON_ENUM') rejected++; }
  }
  assert.strictEqual(rejected, 4, 'all v5-only enums must be rejected by v2');

  for (const vector of V5_VECTORS.vectors) {
    const bytes = vector.kind === 'node'
      ? profiles.canonicalNodeBytesWithProfile(vector.input, profiles.V5_PROFILE)
      : profiles.canonicalEdgeBytesWithProfile(vector.input, profiles.V5_PROFILE);
    assert.strictEqual(sha256Of(bytes), vector.expectedSha256, vector.name + ' drifted');
  }

  const dispatched = profiles.verifyReceiptProfile(V4_RECEIPT.receipt);
  assert.strictEqual(dispatched.ok, true);
  assert.strictEqual(dispatched.profile.canonicalization, 'canonicalization/v2');

  return {
    name: '05-v5-profile',
    ok: true,
    conclusion: 'v5 requires canonicalization/v3; v4/v2 frozen profile verifies old receipts by (graphSchema, canonicalization)',
    v5Vectors: V5_VECTORS.vectors.length,
    v2RejectedV5Enums: rejected,
    oldReceiptProfile: dispatched.profile.graphSchema + ' / ' + dispatched.profile.canonicalization,
  };
}

module.exports = { run };

if (require.main === module) {
  console.log(JSON.stringify(run(), null, 2));
}
