'use strict';

/**
 * v5 / canonicalization/v3 黄金向量生成器（M0 spike 夹具）。
 *
 * 用法：`node tests/fixtures/canonicalization/generate-v5.js`
 *
 * v2 的 19 组黄金向量（golden-vectors.json）保持冻结不动；本文件只生成 v5 增量：
 * Conflict 节点、conflicts-with 边、unknown 强度、declared 边（与 v4 字节一致性）。
 * 值编码规则不变，因此 declared 边在 v4/v2 与 v5/v3 下必须逐字节相同。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const prim = require(path.join(__dirname, '..', '..', '..', 'shared', 'graph-primitives'));
const profiles = require(path.join(__dirname, '..', '..', 'spikes', 'v5-profile'));

function sha256Of(buffer) {
  return 'sha256:' + crypto.createHash('sha256').update(buffer).digest('hex');
}

const conflictId = 'conflict:' + crypto.createHash('sha256').update('mc_01').digest('hex').slice(0, 16);

const vectors = [
  {
    name: 'conflict-node-open',
    covers: 'Conflict 节点 / open 状态 / weak 强度',
    kind: 'node',
    input: {
      id: conflictId,
      type: 'Conflict',
      contentHash: 'sha256:' + crypto.createHash('sha256').update('conflict-content').digest('hex'),
      source: 'merge-plan:plan_fixture',
      recordedAt: 19700,
      occurredAt: null,
      validFrom: null,
      validTo: null,
      scope: 'pocket',
      status: 'open',
      evidenceStrength: 'weak',
      provenance: {
        kind: 'divergent-edit',
        sides: [
          { ref: 'claim:alpha', digest: 'sha256:' + crypto.createHash('sha256').update('side-a').digest('hex'), actor: 'ag_0123456789ab', trustDomain: 'td:acme' },
          { ref: 'claim:beta', digest: 'sha256:' + crypto.createHash('sha256').update('side-b').digest('hex'), actor: 'ag_ba9876543210', trustDomain: 'td:acme' },
        ],
        mergeConflictId: 'mc_01',
        planId: 'plan_fixture',
        rule: 'divergent-edit/v1',
      },
      legacyId: null,
      label: 'alpha vs beta',
    },
  },
  {
    name: 'conflict-node-resolved',
    covers: 'Conflict 节点 / resolved 状态 / resolution 元数据',
    kind: 'node',
    input: {
      id: conflictId,
      type: 'Conflict',
      contentHash: 'sha256:' + crypto.createHash('sha256').update('conflict-resolved').digest('hex'),
      source: 'merge-plan:plan_fixture',
      recordedAt: 19701,
      occurredAt: null,
      validFrom: null,
      validTo: null,
      scope: 'pocket',
      status: 'resolved',
      evidenceStrength: 'weak',
      provenance: {
        kind: 'divergent-edit',
        sides: [
          { ref: 'claim:alpha', digest: 'sha256:' + crypto.createHash('sha256').update('side-a').digest('hex'), actor: 'ag_0123456789ab', trustDomain: 'td:acme' },
          { ref: 'claim:beta', digest: 'sha256:' + crypto.createHash('sha256').update('side-b').digest('hex'), actor: 'ag_ba9876543210', trustDomain: 'td:acme' },
        ],
        mergeConflictId: 'mc_01',
        planId: 'plan_fixture',
        rule: 'divergent-edit/v1',
        resolution: { by: 'human_12345678', changeId: 'cs_fixture', chosenSide: 'claim:alpha', approvedAt: 19702 },
      },
      legacyId: null,
      label: 'alpha vs beta (resolved)',
    },
  },
  {
    name: 'conflicts-with-edge',
    covers: 'conflicts-with 边 / basis detected',
    kind: 'edge',
    input: {
      from: conflictId,
      to: 'claim:alpha',
      type: 'conflicts-with',
      source: 'merge-plan:plan_fixture',
      evidenceStrength: 'weak',
      scope: 'pocket',
      recordedAt: 19700,
      occurredAt: null,
      span: 'intra',
      basis: 'detected',
      validFrom: null,
      validTo: null,
      provenance: { mergeConflictId: 'mc_01' },
    },
  },
  {
    name: 'unknown-strength-node',
    covers: 'unknown 强度节点（导入谱系）',
    kind: 'node',
    input: {
      id: 'claim:imported',
      type: 'Claim',
      label: 'imported claim',
      contentHash: 'sha256:' + crypto.createHash('sha256').update('imported-claim').digest('hex'),
      source: 'proof-packet:fixture',
      recordedAt: 19703,
      occurredAt: null,
      validFrom: null,
      validTo: null,
      scope: 'pocket',
      status: 'active',
      evidenceStrength: 'unknown',
      provenance: { origin: 'imported', derived: true },
      legacyId: null,
    },
  },
  {
    name: 'declared-edge-parity',
    covers: 'declared 边：v5/v3 与 v4/v2 值编码逐字节一致',
    kind: 'edge',
    input: {
      from: 'test:run_fixture/0123456789abcdef',
      to: 'claim:alpha',
      type: 'declared',
      source: 'log.md',
      evidenceStrength: 'weak',
      scope: 'pocket',
      recordedAt: 19704,
      occurredAt: null,
      span: 'intra',
      basis: 'declared-verification',
      validFrom: null,
      validTo: null,
      provenance: { kind: 'test-binding' },
    },
  },
];

function encode(kind, input, profile) {
  return kind === 'node'
    ? profiles.canonicalNodeBytesWithProfile(input, profile)
    : profiles.canonicalEdgeBytesWithProfile(input, profile);
}

const fixtureVectors = vectors.map((vector) => {
  const buffer = encode(vector.kind, vector.input, profiles.V5_PROFILE);
  const record = {
    name: vector.name,
    covers: vector.covers,
    kind: vector.kind,
    input: vector.input,
    expectedLength: buffer.length,
    expectedSha256: sha256Of(buffer),
  };
  if (buffer.length <= 512) record.expectedHex = buffer.toString('hex');
  if (vector.kind === 'edge' && vector.input.type !== 'conflicts-with') {
    const v4 = encode(vector.kind, vector.input, profiles.V4_PROFILE);
    record.v4ParitySha256 = sha256Of(v4);
    record.v4ParityHex = v4.toString('hex');
  }
  return record;
});

const fixture = {
  canonicalization: profiles.V5_PROFILE.canonicalization,
  graphSchema: profiles.V5_PROFILE.graphSchema,
  note: 'v5 枚举表进入规范化校验路径，因此 v5 必须使用 canonicalization/v3；值编码不变。'
    + ' v2 的 19 组黄金向量保持冻结不动，本文件只覆盖 v5 增量。',
  v4Canonicalization: profiles.V4_PROFILE.canonicalization,
  v4GraphSchema: profiles.V4_PROFILE.graphSchema,
  vectors: fixtureVectors,
};

const target = path.join(__dirname, 'v5-golden-vectors.json');
fs.writeFileSync(target, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
console.log('wrote ' + target + ' with ' + fixtureVectors.length + ' v5 vectors');
