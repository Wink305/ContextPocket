'use strict';

/**
 * v4/v2 兼容回执 fixture 生成器（4.0 M0）。
 *
 * 用法：`node tests/fixtures/receipts/generate.js`
 *
 * 生成一份 node-graph/v4 + canonicalization/v2 的 receipt v2，冻结后用于锁住
 * 「旧回执不重算、不迁移，按 (graphSchema, canonicalization) 查冻结 profile 仍可验证」。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const prim = require(path.join(__dirname, '..', '..', '..', 'shared', 'graph-primitives'));
const receipt = require(path.join(__dirname, '..', '..', '..', 'shared', 'graph-receipt'));

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

const graph = {
  nodes: [
    {
      id: 'claim:alpha',
      type: 'Claim',
      label: 'alpha',
      source: 'log.md',
      recordedAt: 1,
      occurredAt: null,
      validFrom: null,
      validTo: null,
      scope: 'pocket',
      status: 'active',
      evidenceStrength: 'strong',
      provenance: { kind: 'fixture', eventId: 'evt_fixture' },
      legacyId: null,
      contentHash: '',
    },
    {
      id: 'event:T1',
      type: 'Event',
      label: 'turn one',
      source: 'log.md',
      recordedAt: 1,
      occurredAt: null,
      validFrom: null,
      validTo: null,
      scope: 'pocket',
      status: 'active',
      evidenceStrength: 'strong',
      provenance: { kind: 'fixture', eventId: 'evt_fixture' },
      legacyId: null,
      contentHash: '',
    },
  ],
  edges: [
    {
      from: 'event:T1',
      to: 'claim:alpha',
      type: 'supports',
      source: 'log.md',
      evidenceStrength: 'strong',
      scope: 'pocket',
      recordedAt: 1,
      occurredAt: null,
      span: 'intra',
      basis: null,
      validFrom: null,
      validTo: null,
      provenance: { kind: 'fixture' },
    },
  ],
};

const v1 = {
  schema: 'contextpocket-receipt/v1',
  bodySha256: sha256('fixture-body'),
  snapshotId: 'snapshot-v4-v2-fixture',
  memoryDigest: sha256('fixture-memory'),
  verdict: 'GO',
};

const v2 = receipt.upgradeReceipt(v1, {
  graph,
  proofNodeIds: ['claim:alpha', 'event:T1', 'claim:absent'],
  prevReceiptHash: null,
  verification: { level: 'deep', nodeLeavesChecked: true },
});

const check = receipt.verifyReceipt(v2);
if (!check.ok) throw new Error('generated fixture does not verify: ' + JSON.stringify(check));

const fixture = {
  note: '4.0 M0 冻结的 node-graph/v4 + canonicalization/v2 receipt v2；不重算、不迁移。',
  graphSchema: prim.GRAPH_SCHEMA,
  canonicalization: prim.CANONICALIZATION_VERSION,
  receipt: v2,
};

const target = path.join(__dirname, 'v4-v2-compat.json');
fs.writeFileSync(target, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
console.log('wrote ' + target + ' with graphRoot ' + v2.graphRoot + ' and ' + v2.proofs.length + ' proofs');
