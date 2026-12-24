#!/usr/bin/env node
'use strict';

/**
 * 生成 M5 公开确定性测试向量 tests/fixtures/proof-packet/m5-vectors.json：
 * 固定 32B 种子 Ed25519 测试密钥、固定 createdAt、固定源图与脱敏清单，
 * 保证 packet / .ctxproof 序列化字节 / verifier --json 输出全部逐字节可重现。
 * （测试专用密钥，仅用于公开测试向量，不用于任何真实签名身份。）
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pp = require('../shared/proof-packet');
const pv = require('../shared/proof-verify');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'tests', 'fixtures', 'proof-packet', 'm5-vectors.json');
const SEED = crypto.createHash('sha256').update('contextpocket-m5-public-test-vector-key').digest();
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const privateKey = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, SEED]), format: 'der', type: 'pkcs8' });
const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const publicKeyObj = crypto.createPublicKey(privateKey);
const publicKey = publicKeyObj.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');

function node(id, type, label, extra = {}) {
  return Object.assign({
    id, type, label, source: 'm5-vector-fixture', scope: 'pocket',
    status: 'active', evidenceStrength: 'strong', provenance: { fixture: 'm5' },
  }, extra);
}
function edge(from, to, type) {
  return { from, to, type, source: 'm5-vector-fixture', evidenceStrength: 'strong', scope: 'pocket', span: 'intra', basis: 'declared' };
}

const graph = {
  nodes: [
    node('claim:cve-fixed', 'Claim', 'CVE-2026-0001 fixed by upgrading parser to 2.4.1'),
    node('ev:unit-test', 'Evidence', 'unit test parser-cve.test.js passed', { evidenceStrength: 'verified' }),
    node('ev:review', 'Evidence', 'independent security review signed off', { evidenceStrength: 'verified' }),
    node('ev:refute-old', 'Evidence', 'old parser 2.4.0 still vulnerable (superseded)', { status: 'superseded', evidenceStrength: 'weak' }),
    node('constraint:no-breaking-api', 'Constraint', 'public parse() signature must not change', { evidenceStrength: 'verified' }),
    node('decision:upgrade-path', 'Decision', 'upgrade via compatibility shim layer'),
    node('secret:customer-token', 'Evidence', 'confidential customer tenant identifier', { evidenceStrength: 'weak' }),
    node('ev:performance-note', 'Evidence', 'benchmark overhead within 3 percent', { evidenceStrength: 'weak' }),
    node('noise:unrelated-a', 'Evidence', 'unrelated styling tweak', { evidenceStrength: 'inferred' }),
    node('noise:unrelated-b', 'Evidence', 'unrelated doc typo', { evidenceStrength: 'inferred' }),
  ],
  edges: [
    edge('ev:unit-test', 'claim:cve-fixed', 'supports'),
    edge('ev:review', 'claim:cve-fixed', 'supports'),
    edge('ev:refute-old', 'claim:cve-fixed', 'refutes'),
    edge('constraint:no-breaking-api', 'decision:upgrade-path', 'assumed-in'),
    edge('decision:upgrade-path', 'claim:cve-fixed', 'implements'),
    edge('ev:performance-note', 'decision:upgrade-path', 'supports'),
    edge('secret:customer-token', 'ev:review', 'depends-on'),
    edge('noise:unrelated-a', 'noise:unrelated-b', 'depends-on'),
  ],
};

const baseOptions = {
  graph,
  roots: ['claim:cve-fixed'],
  minNodes: undefined,
  minimize: false,
  maxHops: 2,
  budget: { maxNodes: 200, maxEdges: 400 },
  redactions: [
    { nodeId: 'ev:review', reason: 'secret' },
    { nodeId: 'decision:upgrade-path', reason: 'third-party' },
  ],
  hideSourceRoot: false,
  createdAt: '2026-06-15T08:30:00.000Z',
  actorId: 'human_m5vector01',
  workspace: 'ws_m5_vectors',
  scopePockets: ['default'],
  trustDomains: ['td:public-test'],
};

const signedBuilt = pp.buildProofPacket(Object.assign({}, baseOptions, { sign: true, privateKey }));
const unsignedBuilt = pp.buildProofPacket(Object.assign({}, baseOptions, { sign: false }));
if (!signedBuilt.ok || !unsignedBuilt.ok) {
  console.error('failed to build vectors:', signedBuilt.reason || unsignedBuilt.reason);
  process.exit(1);
}
const pinnedResult = pv.verifyProofPacket(signedBuilt.packet, { pin: { publicKey } });
if (!pinnedResult.ok || pinnedResult.trust !== 'pinned') {
  console.error('vector self-verification failed:', pinnedResult);
  process.exit(1);
}

const fixture = {
  schema: 'm5-proof-vectors/v1',
  status: 'experimental',
  note: 'Deterministic M5 Exchange Fabric test vectors (Ed25519 test-only key from fixed SHA-256 seed). Regenerate with node scripts/generate-m5-vectors.js.',
  seedHex: SEED.toString('hex'),
  privateKeyPem,
  publicKey,
  keyId: 'ed25519:' + crypto.createHash('sha256').update(Buffer.from(publicKey, 'base64url')).digest('hex').slice(0, 16),
  buildOptions: Object.assign({}, baseOptions, { graph: undefined, sign: true }),
  graph,
  packet: signedBuilt.packet,
  unsignedPacket: unsignedBuilt.packet,
  ctxproofText: signedBuilt.text,
  unsignedCtxproofText: unsignedBuilt.text,
  expectedPinnedResult: pinnedResult,
  expectedPinnedJson: JSON.stringify(pinnedResult),
  expectedUnsignedJson: JSON.stringify(pv.verifyProofPacket(unsignedBuilt.packet)),
};

fs.writeFileSync(OUT, JSON.stringify(fixture, null, 2) + '\n', 'utf8');
console.log('wrote ' + OUT + ' (packet nodes=' + fixture.packet.nodes.length + ', redactions=' + fixture.packet.redactions.length + ', publicKey=' + publicKey + ')');
