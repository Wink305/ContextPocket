'use strict';

/**
 * 4.0 M0 黄金样本生成器（确定性、可重复运行）
 *
 * 产出：
 *   - tests/fixtures/contracts/v4.samples.json
 *   - tests/fixtures/proof-packet/vectors.json
 *
 * 所有派生字段（certDigest / certId / frameDigest / frameId / planId / eventId /
 * proofDigest / testId / certificateId / 证明包签名）都由本脚本按契约重新计算，
 * 不手填哈希；证明包里的 Merkle 包含/排除证明用 shared/graph-primitives.js 现算。
 *
 * 运行：node tests/fixtures/contracts/generate-v4.js
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { canonicalJson } = require('../../../shared/memory-snapshot');
const {
  canonicalBytes,
  buildLeaves,
  merkleRoot,
  inclusionProof,
  exclusionProof,
  compareNodeId,
} = require('../../../shared/graph-primitives');

const OUT_SAMPLES = path.join(__dirname, 'v4.samples.json');
const OUT_VECTORS = path.join(__dirname, '..', 'proof-packet', 'vectors.json');

// ============================================================
// 确定性工具
// ============================================================

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}
function digestOf(value) {
  return 'sha256:' + sha256Hex(canonicalJson(value));
}
function bytesDigestOf(value) {
  return 'sha256:' + crypto.createHash('sha256').update(canonicalBytes(value)).digest('hex');
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const h = (label) => 'sha256:' + sha256Hex('cp4-fixture:' + label);
function hexId(prefix, label, len) {
  return prefix + sha256Hex('cp4-id:' + label).slice(0, len);
}
const evt = (label) => hexId('evt_', label, 24);
const ob = (label) => hexId('ob_', label, 16);
const cn = (label) => hexId('cn_', label, 20);
const cap = (label) => hexId('cap_', label, 16);
const lease = (label) => hexId('lease_', label, 16);
const task = (label) => hexId('task_', label, 12);
const frame = (label) => hexId('frame_', label, 24);
const cert = (label) => hexId('cert_', label, 24);
const ckpt = (label) => hexId('ckpt_', label, 16);
const plan = (label) => hexId('plan_', label, 16);
const run = (label) => hexId('run_', label, 24);
const ag = (label) => hexId('ag_', label, 12);
const human = (label) => hexId('human_', label, 8);
const testIdOf = (runId, classname, name) => 'test:' + runId + '/' + sha256Hex(classname + '\u0000' + name).slice(0, 16);

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

function keyPairFromSeed(label) {
  const seed = crypto.createHash('sha256').update('cp4-ed25519-seed:' + label, 'utf8').digest();
  const privateKey = crypto.createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const rawPublic = spki.subarray(spki.length - 32);
  const publicKey = rawPublic.toString('base64url');
  const keyId = 'ed25519:' + crypto.createHash('sha256').update(rawPublic).digest('hex').slice(0, 16);
  return { privateKey, rawPublic, publicKey, keyId };
}

function signText(kp, text) {
  return crypto.sign(null, Buffer.from(text, 'utf8'), kp.privateKey).toString('base64url');
}

/** 只满足形状校验的 64 字节签名（base64url，86 字符）。 */
function shapeSig(label) {
  return crypto.createHash('sha512').update('cp4-sig:' + label, 'utf8').digest().subarray(0, 64).toString('base64url');
}

// ============================================================
// 共享身份与公共夹具
// ============================================================

const OWNER = human('owner');
const AG1 = ag('agent-1');
const AG2 = ag('agent-2');
const T1 = task('t1');
const KP_OWNER = keyPairFromSeed('owner');
const KP_AGENT = keyPairFromSeed('agent-1');
const KP_PACKET = keyPairFromSeed('packet-issuer');
const KP_OTHER = keyPairFromSeed('other-issuer');

const EV_OPEN = evt('task-open');
const EV_REQ = evt('req-r1');
const EV_TEST = evt('req-r2');
const EV_CKPT = evt('task-checkpoint');
const EV_LAST = evt('task-last');
const EV_MERGE = {
  e1: evt('merge-e1'),
  e2: evt('merge-e2'),
  e3: evt('merge-e3'),
  e4: evt('merge-e4'),
  e5: evt('merge-e5'),
  e6: evt('merge-e6'),
};
const OB_R1 = ob('req-r1');
const OB_R2 = ob('req-r2');
const CN_CONSTRAINT = cn('constraint-timeout');
const CN_DECISION = cn('decision-504');
const CN_QUESTION = cn('question-retry');

function anchor(pocket, file, block, label) {
  return { pocket, file, block, sourceHash: h('anchor:' + label) };
}

const OBL_R1 = {
  schema: 'obligation/v1',
  id: OB_R1,
  kind: 'requirement',
  priority: 'P0',
  statement: '登录请求超过 5 秒必须返回 504 与明确错误码',
  source: { pocket: 'api', file: 'requirements.md', eventId: EV_REQ, derivation: 'requirements.md#R1' },
  match: { by: 'anchor', value: 'requirements.md#R1' },
  threshold: { minStrength: 'weak', minSources: 1, tests: true },
  status: 'covered',
  dependsOn: [],
  proposedBy: OWNER,
};

const OBL_R2 = {
  schema: 'obligation/v1',
  id: OB_R2,
  kind: 'test',
  priority: 'P1',
  statement: '超时路径必须有自动化测试覆盖',
  source: { pocket: 'api', file: 'tests/timeout.test.js', eventId: EV_TEST, derivation: 'test-verifies' },
  match: { by: 'test-verifies', value: 'tests/timeout.test.js' },
  threshold: { minStrength: 'inferred', minSources: 1 },
  status: 'gap',
  dependsOn: [OB_R1],
  proposedBy: OWNER,
};

const CONT_RULES = ['COVERAGE', 'ANCHOR_EXISTS', 'ANCHOR_IN_SCOPE', 'GROUP_COVER', 'CITATION_EXPOSED', 'HASH_BIND'];

function v(name, doc, why) {
  return why ? { name, why, doc } : { name, doc };
}
function bad(name, expect, doc) {
  return { name, expect, doc };
}
function mutate(doc, fn) {
  const copy = clone(doc);
  fn(copy);
  return copy;
}

// ============================================================
// 1. obligation/v1
// ============================================================

function obligationSamples() {
  const valid = [v('requirement-p0-covered', OBL_R1), v('test-gap-p1', OBL_R2)];
  const invalid = [
    bad('unknown-kind', 'UNKNOWN_KIND', mutate(OBL_R1, (d) => { d.kind = 'wish'; })),
    bad('unknown-priority', 'UNKNOWN_PRIORITY', mutate(OBL_R1, (d) => { d.priority = 'P9'; })),
    bad('unknown-status', 'UNKNOWN_STATUS', mutate(OBL_R1, (d) => { d.status = 'done'; })),
    bad('model-proposed', 'MODEL_OBLIGATION', mutate(OBL_R1, (d) => { d.proposedBy = 'model:claude'; })),
    bad('unsafe-source-file', 'UNKNOWN_SOURCE', mutate(OBL_R1, (d) => { d.source = { pocket: 'api', file: '../etc/passwd' }; })),
    bad('bad-match-by', 'BAD_MATCH', mutate(OBL_R1, (d) => { d.match = { by: 'semantic-similarity', value: 'x' }; })),
    bad('bad-threshold', 'BAD_THRESHOLD', mutate(OBL_R1, (d) => { d.threshold = { minStrength: 'absolute' }; })),
    bad('dangling-dep', 'DANGLING_DEP', mutate(OBL_R1, (d) => { d.dependsOn = ['ob_not-a-hex']; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(OBL_R1, (d) => { d.modality = 'must'; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 2. cir/v1
// ============================================================

function cirNode(id, kind, slot, text, strength, anchors, extra) {
  return Object.assign({
    id,
    kind,
    slot,
    text,
    polarity: 'pro',
    modality: 'must',
    strength,
    status: 'active',
    temporal: null,
    trust: 'self',
    anchors,
    origin: { source: 'memory-ir' },
    lineage: [],
    cost: { bytes: text.length * 3, tokens: Math.ceil(text.length / 2) },
    reason: 'fixture',
  }, extra || {});
}

function buildCir() {
  const nodes = [
    cirNode(CN_CONSTRAINT, 'constraint', 'hardConstraints', '登录请求超过 5 秒必须返回 504', 'confirmed',
      [anchor('api', 'requirements.md', 'R1', 'req-r1')]),
    cirNode(CN_DECISION, 'decision', 'decisions', '超时统一返回 504', 'confirmed',
      [anchor('api', 'decisions.md', 'D7', 'adr-7')]),
    cirNode(CN_QUESTION, 'question', 'gaps', '重试次数是否需要配置？', 'hypothetical', []),
  ];
  return {
    schema: 'cir/v1',
    snapshot: { snapshotId: h('snap'), graphRoot: h('graph-root'), memoryDigest: h('memory-digest') },
    intent: { intentDigest: h('intent'), taskKind: 'fix', goal: '修复登录超时', role: 'implementer' },
    profile: { id: 'claude-sonnet-4.5', profileDigest: h('profile'), effectiveTokens: 160000 },
    obligations: [OBL_R1, OBL_R2],
    nodes,
    edges: [
      { type: 'supports', from: CN_DECISION, to: CN_CONSTRAINT, basis: 'adr', strength: 'strong' },
      { type: 'discharges', from: OB_R1, to: CN_CONSTRAINT },
    ],
    discharges: [
      { obligation: OB_R1, by: [CN_CONSTRAINT], proof: 'direct', certificate: h('coverage-cert') },
      { obligation: OB_R2, by: [], proof: 'gap' },
    ],
    diagnostics: [
      { code: 'CIR_GAP', pass: 'cover', severity: 'warn', message: 'test obligation has no covering test yet', refs: [OB_R2] },
    ],
  };
}

function cirSamples() {
  const base = buildCir();
  const valid = [v('fix-task-with-gap', base)];
  const invalid = [
    bad('unanchored-fact', 'UNANCHORED_CLAIM', mutate(base, (d) => { d.nodes[0].anchors = []; })),
    bad('covered-with-gap-proof', 'DISCHARGE_MISMATCH', mutate(base, (d) => {
      d.discharges[0] = { obligation: OB_R1, by: [], proof: 'gap' };
    })),
    bad('dangling-discharge', 'DANGLING_REF', mutate(base, (d) => {
      d.discharges[1].obligation = ob('ghost');
    })),
    bad('duplicate-node-id', 'DUPLICATE_ID', mutate(base, (d) => {
      d.nodes[1].id = d.nodes[0].id;
    })),
    bad('unknown-node-kind', 'UNKNOWN_KIND', mutate(base, (d) => { d.nodes[0].kind = 'unicorn'; })),
    bad('bad-diagnostic-pass', 'DIAGNOSTIC_PASS', mutate(base, (d) => { d.diagnostics[0].pass = 'magic'; })),
    bad('missing-discharge', 'DISCHARGE_MISMATCH', mutate(base, (d) => { d.discharges = [d.discharges[0]]; })),
    bad('edge-dangling', 'DANGLING_REF', mutate(base, (d) => { d.edges[0].to = cn('ghost'); })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.complete = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 3. coverage-certificate/v1
// ============================================================

function coveredRow() {
  return {
    obligationId: OB_R1,
    anchor: anchor('api', 'requirements.md', 'R1', 'req-r1'),
    pageIndex: 0,
    framePageHash: h('frame-page-0'),
    proof: {
      kind: 'inclusion',
      nodeId: CN_CONSTRAINT,
      leafHash: h('leaf-constraint'),
      index: 2,
      siblings: [h('sib-1'), h('sib-2'), h('sib-3')],
      leafCount: 5,
    },
    reason: 'constraint-anchor',
  };
}

function missingRow() {
  return {
    obligationId: OB_R2,
    reason: 'no-evidence',
    detail: 'no ingested test verifies this obligation yet',
    resolvableBy: ['tests/timeout.test.js'],
    minimalSet: ['tests/timeout.test.js'],
  };
}

function sealCert(doc) {
  delete doc.certId;
  delete doc.certDigest;
  const expected = digestOf(doc);
  doc.certDigest = expected;
  doc.certId = 'cert_' + expected.slice(7, 31);
  return doc;
}

function buildIncompleteCert() {
  return sealCert({
    schema: 'coverage-certificate/v1',
    certId: '',
    frameId: frame('t1'),
    frameDigest: h('frame-digest'),
    taskId: T1,
    queryDigest: h('query'),
    snapshot: { sourceSnapshotHash: h('snap-source'), graphRoot: h('graph-root'), leafCount: 5 },
    ruleset: { id: 'context-cover', version: '1.0.0', rulesHash: h('ruleset') },
    generator: { name: 'contextpocket/context-compiler', version: '4.0.0-m0' },
    obligations: [OBL_R1, OBL_R2],
    coveredBy: [coveredRow()],
    missing: [missingRow()],
    coverage: { total: 2, covered: 1, missing: 1, ratio: { num: 1, den: 2 } },
    verdict: 'incomplete',
    complete: false,
    cgl: 1,
    verificationLevel: 'self-contained',
    assumptions: ['syntactic coverage only; not semantic sufficiency'],
    certDigest: '',
  });
}

function buildCompleteCert() {
  return sealCert({
    schema: 'coverage-certificate/v1',
    certId: '',
    frameId: frame('t1'),
    frameDigest: h('frame-digest'),
    taskId: T1,
    queryDigest: h('query'),
    snapshot: { sourceSnapshotHash: h('snap-source'), graphRoot: h('graph-root'), leafCount: 5 },
    ruleset: { id: 'context-cover', version: '1.0.0', rulesHash: h('ruleset') },
    generator: { name: 'contextpocket/context-compiler', version: '4.0.0-m0' },
    obligations: [OBL_R1],
    coveredBy: [coveredRow()],
    missing: [],
    coverage: { total: 1, covered: 1, missing: 0, ratio: { num: 1, den: 1 } },
    verdict: 'complete',
    complete: true,
    cgl: 2,
    verificationLevel: 'snapshot-bound',
    assumptions: ['syntactic coverage only; not semantic sufficiency'],
    certDigest: '',
  });
}

function coverageCertSamples() {
  const base = buildIncompleteCert();
  const valid = [v('incomplete-with-gap', base), v('complete-snapshot-bound', buildCompleteCert())];
  const invalid = [
    bad('overclaim-complete', 'COVERAGE_OVERCLAIM', mutate(base, (d) => { d.verdict = 'complete'; d.complete = true; })),
    bad('ratio-mismatch', 'RATIO_INVALID', mutate(base, (d) => { d.coverage.ratio = { num: 2, den: 2 }; })),
    bad('assumption-missing', 'ASSUMPTION_MISSING', mutate(base, (d) => { d.assumptions = []; })),
    bad('digest-tampered', 'DIGEST_MISMATCH', mutate(base, (d) => { d.certDigest = h('tampered'); })),
    bad('proof-sibling-length', 'INVALID_PROOF', mutate(base, (d) => { d.coveredBy[0].proof.siblings = [h('sib-1')]; })),
    bad('proof-leafcount-mismatch', 'INVALID_PROOF', mutate(base, (d) => { d.coveredBy[0].proof.leafCount = 7; })),
    bad('coverage-counter-mismatch', 'COVERAGE_MISMATCH', mutate(base, (d) => { d.coverage.covered = 2; })),
    bad('unknown-obligation-ref', 'UNKNOWN_OBLIGATION', mutate(base, (d) => { d.missing[0].obligationId = ob('ghost'); })),
    bad('duplicate-obligation', 'DUPLICATE_OBLIGATION', mutate(base, (d) => { d.obligations = [OBL_R1, OBL_R1]; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.semanticSufficient = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 4. context-frame/v1
// ============================================================

function sealFrame(doc) {
  delete doc.frameId;
  delete doc.frameDigest;
  const expected = digestOf(doc);
  doc.frameDigest = expected;
  doc.frameId = 'frame_' + expected.slice(7, 31);
  return doc;
}

function buildFrame() {
  return sealFrame({
    schema: 'context-frame/v1',
    frameId: '',
    frameDigest: '',
    parentFrameId: null,
    taskId: T1,
    snapshot: { sourceSnapshotHash: h('snap-source'), graphRoot: h('graph-root'), leafCount: 5 },
    queryDigest: h('query'),
    profile: { id: 'claude-sonnet-4.5', profileDigest: h('profile') },
    backend: 'prompt',
    cgl: 1,
    pages: [
      {
        pageId: 'pg_pinned_head',
        kind: 'pinned',
        slot: 'pinned_head',
        anchor: anchor('api', 'requirements.md', 'R1', 'req-r1'),
        contentHash: h('page-pinned'),
        tokens: 120,
        truncated: false,
        obligationIds: [OB_R1],
        source: 'requirements.md#R1',
      },
      {
        pageId: 'pg_evidence_body',
        kind: 'evidence',
        slot: 'evidence_body',
        anchor: anchor('api', 'decisions.md', 'D7', 'adr-7'),
        contentHash: h('page-evidence'),
        tokens: 80,
        truncated: false,
        obligationIds: [],
        source: 'decisions.md#D7',
      },
      {
        pageId: 'pg_gaps',
        kind: 'gap',
        slot: 'gaps_omissions',
        contentHash: h('page-gap'),
        tokens: 20,
        truncated: false,
        obligationIds: [OB_R2],
      },
      {
        pageId: 'pg_footer',
        kind: 'footer',
        slot: 'footer',
        contentHash: h('page-footer'),
        tokens: 10,
        truncated: false,
        obligationIds: [],
      },
    ],
    obligations: [OBL_R1, OBL_R2],
    coverage: {
      total: 2,
      covered: 1,
      missing: 1,
      verdict: 'incomplete',
      ratio: { num: 1, den: 2 },
      certificateDigest: h('coverage-cert'),
    },
    exposed: { anchors: ['api/requirements.md#R1', 'api/decisions.md#D7'] },
    omissions: [{ ref: 'api/archive/2026-10.md', reason: 'budget', detail: 'older notes dropped' }],
    faults: [{ code: 'FRAME_INCOMPLETE', severity: 'warn', message: '1 obligation has no evidence in frame' }],
    acceptGaps: [],
  });
}

function contextFrameSamples() {
  const base = buildFrame();
  const valid = [v('prompt-backend-incomplete', base)];
  const invalid = [
    bad('pinned-truncated', 'PINNED_TRUNCATED', mutate(base, (d) => { d.pages[0].truncated = true; })),
    bad('p0-not-pinned', 'PINNED_MISSING', mutate(base, (d) => { d.pages[0].obligationIds = []; })),
    bad('accept-p0-gap', 'PINNED_MISSING', mutate(base, (d) => {
      d.acceptGaps = [{ obligationId: OB_R1, actor: OWNER, reason: 'skip' }];
    })),
    bad('unknown-backend', 'UNKNOWN_BACKEND', mutate(base, (d) => { d.backend = 'chat'; })),
    bad('unknown-slot', 'UNKNOWN_SLOT', mutate(base, (d) => { d.pages[0].slot = 'somewhere'; })),
    bad('dangling-obligation', 'DANGLING_OBLIGATION', mutate(base, (d) => { d.pages[1].obligationIds = [ob('ghost')]; })),
    bad('digest-mismatch', 'DIGEST_MISMATCH', mutate(base, (d) => { d.frameDigest = h('other'); })),
    bad('duplicate-page', 'DUPLICATE_PAGE', mutate(base, (d) => { d.pages[1].pageId = d.pages[0].pageId; })),
    bad('complete-with-missing', 'COVERAGE_MISMATCH', mutate(base, (d) => {
      d.coverage.verdict = 'complete';
    })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.complete = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 5. model-profile/v1
// ============================================================

function buildModelProfile() {
  return {
    schema: 'model-profile/v1',
    id: 'claude-sonnet-4.5',
    contextTokens: 200000,
    effectiveTokens: 150000,
    safetyRatio: 800,
    costModel: 'codepoint-v1',
    supportsTools: true,
    supportsAnchors: true,
    jsonOnly: false,
    prefersCompact: false,
    cache: {
      mode: 'prefix',
      minPrefixTokens: 1024,
      blockTokens: 1024,
      ttlSeconds: 300,
      writeMultPermille: 1250,
      hitMultPermille: 100,
      breakpoints: 2,
    },
    layout: {
      stablePrefix: true,
      bookend: false,
      maxRepeat: 2,
      tailRepeatMaxRatioPermille: 150,
      riskWeights: { hard: 5, evidence: 2, gaps: 3 },
    },
    tokenizer: { kind: 'estimate', bytesPerTokenPermille: 4000 },
  };
}

function modelProfileSamples() {
  const base = buildModelProfile();
  const valid = [v('claude-sonnet-4.5', base)];
  const invalid = [
    bad('effective-exceeds-context', 'EFFECTIVE_TOKENS_EXCEEDED', mutate(base, (d) => { d.effectiveTokens = 200001; })),
    bad('effective-exceeds-safety', 'EFFECTIVE_TOKENS_EXCEEDED', mutate(base, (d) => { d.effectiveTokens = 160001; })),
    bad('safety-ratio-range', 'BAD_RANGE', mutate(base, (d) => { d.safetyRatio = 1001; })),
    bad('unknown-cost-model', 'UNKNOWN_COST_MODEL', mutate(base, (d) => { d.costModel = 'tokenizer-v2'; })),
    bad('unknown-cache-mode', 'UNKNOWN_CACHE_MODE', mutate(base, (d) => { d.cache.mode = 'magic'; })),
    bad('tail-ratio-exceeded', 'TAIL_RATIO_EXCEEDED', mutate(base, (d) => { d.layout.tailRepeatMaxRatioPermille = 200; })),
    bad('unknown-tokenizer', 'UNKNOWN_TOKENIZER', mutate(base, (d) => { d.tokenizer.kind = 'bpe'; })),
    bad('bad-boolean-type', 'BAD_TYPE', mutate(base, (d) => { d.supportsTools = 'yes'; })),
    bad('float-not-allowed', 'BAD_RANGE', mutate(base, (d) => { d.safetyRatio = 800.5; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.bookendDefault = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 6. layout-plan/v1
// ============================================================

function buildLayoutPlan() {
  const segments = [
    {
      slot: 'stable_prefix', cache: 'cacheable', stability: 'stable', tokens: 100,
      sources: ['absolute.md'], contentRef: h('seg-stable-prefix'), obligationIds: [],
      why: ['global redlines'], positionRisk: 0,
    },
    {
      slot: 'pinned_head', cache: 'cacheable', stability: 'stable', tokens: 200,
      sources: ['requirements.md#R1'], contentRef: h('seg-pinned-head'), obligationIds: [OB_R1],
      why: ['P0 obligation must be pinned'], positionRisk: 0,
    },
    {
      slot: 'evidence_body', cache: 'cacheable', stability: 'semi-stable', tokens: 300,
      sources: ['decisions.md#D7'], contentRef: h('seg-evidence-body'), obligationIds: [OB_R2],
      why: ['decision linked to obligation'], positionRisk: 300,
    },
    {
      slot: 'gaps_omissions', cache: 'dynamic', stability: 'dynamic', tokens: 50,
      sources: [], contentRef: h('seg-gaps-omissions'), obligationIds: [],
      why: ['report missing obligations'], positionRisk: 500,
    },
    {
      slot: 'dynamic_tail', cache: 'dynamic', stability: 'dynamic', tokens: 100,
      sources: ['state.md'], contentRef: h('seg-dynamic-tail'), obligationIds: [],
      why: ['current state and next actions'], positionRisk: 700,
    },
    {
      slot: 'footer', cache: 'dynamic', stability: 'dynamic', tokens: 20,
      sources: [], contentRef: h('seg-footer'), obligationIds: [],
      why: ['generated footer'], positionRisk: 100,
    },
  ];
  const used = segments.reduce((sum, seg) => sum + seg.tokens, 0);
  const cacheableTokens = 600;
  const doc = {
    schema: 'layout-plan/v1',
    layoutVersion: '1',
    capsuleRef: h('capsule-ref'),
    obligations: [OB_R1, OB_R2],
    modelProfile: 'claude-sonnet-4.5',
    budget: { total: 1000, reservedOutput: 200, used },
    prefix: {
      cacheableTokens,
      breakpoints: ['bp:after-pinned_head'],
      hash: digestOf(segments.map((s) => ({ slot: s.slot, tokens: s.tokens, contentRef: s.contentRef }))),
    },
    segments,
    dropped: [{ ref: 'api/archive/2026-10.md', reason: 'budget', recoverable: true }],
    metrics: {
      pinnedPresence: 1000,
      stablePrefixRatio: Math.floor(cacheableTokens * 1000 / used),
      positionRisk: 250,
      estCacheHitTokens: 600,
      estCostMult: 1,
      layoutDeterminism: true,
    },
  };
  doc.planId = digestOf(doc);
  return doc;
}

function layoutPlanSamples() {
  const base = buildLayoutPlan();
  const valid = [v('prompt-layout-stable-prefix', base)];
  const invalid = [
    bad('duplicate-slot', 'DUPLICATE_SLOT', mutate(base, (d) => { d.segments[1].slot = 'stable_prefix'; })),
    bad('slot-order-broken', 'SLOT_ORDER', mutate(base, (d) => {
      const first = d.segments[0];
      d.segments[0] = d.segments[1];
      d.segments[1] = first;
    })),
    bad('budget-used-mismatch', 'BUDGET_MISMATCH', mutate(base, (d) => { d.budget.used = 999; })),
    bad('budget-over-total', 'BUDGET_MISMATCH', mutate(base, (d) => { d.budget.total = 700; })),
    bad('prefix-cacheable-mismatch', 'PREFIX_MISMATCH', mutate(base, (d) => { d.prefix.cacheableTokens = 500; })),
    bad('stable-prefix-ratio-mismatch', 'PREFIX_MISMATCH', mutate(base, (d) => { d.metrics.stablePrefixRatio = 500; })),
    bad('pinned-obligation-dropped', 'PINNED_PRESENCE', mutate(base, (d) => {
      d.dropped = [{ ref: OB_R1, reason: 'budget', recoverable: true }];
    })),
    bad('missing-pinned-head', 'PINNED_PRESENCE', mutate(base, (d) => {
      d.segments = d.segments.filter((s) => s.slot !== 'pinned_head');
    })),
    bad('obligation-not-covered', 'OBLIGATION_MISMATCH', mutate(base, (d) => {
      d.obligations = [OB_R1, OB_R2, ob('extra')];
    })),
    bad('plan-id-tampered', 'PLAN_ID_MISMATCH', mutate(base, (d) => { d.planId = h('other'); })),
    bad('breakpoint-without-tail', 'PREFIX_MISMATCH', mutate(base, (d) => {
      d.prefix.breakpoints = ['bp:after-pinned_tail'];
    })),
    bad('unknown-drop-reason', 'DROP_REASON', mutate(base, (d) => { d.dropped[0].reason = 'boring'; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 7. task-state/v1
// ============================================================

function buildTaskState() {
  const fileAnchor = 'file:src/auth/login.js@' + h('artifact-login');
  return {
    schema: 'task-state/v1',
    taskId: T1,
    projection: 'task-state/1',
    snapshot: { sourceSnapshotHash: h('snap-source'), graphRoot: h('graph-root'), cursor: EV_LAST },
    lifecycle: {
      state: 'checkpointed',
      lastEvent: EV_LAST,
      checkpointId: ckpt('t1'),
      actor: AG1,
    },
    goal: { text: '修复登录超时', anchor: 'req:R1' },
    acceptance: [
      { id: 'A1', text: '超时请求返回 504 与错误码', status: 'open', evidence: [], anchor: 'evt:' + EV_OPEN + '#acceptance' },
    ],
    obligations: [
      { id: 'R1', text: '登录请求超过 5 秒必须返回 504', kind: 'hard', status: 'active', pinned: true, anchor: 'req:R1' },
    ],
    plan: {
      nodes: [
        { id: 'n1', text: '定位超时路径', deps: [], status: 'done', anchor: 'evt:' + EV_OPEN + '#plan-1' },
        { id: 'n2', text: '补超时测试', deps: ['n1'], status: 'doing', anchor: 'state:next#1' },
      ],
    },
    decisions: [
      { id: 'D7', text: '超时统一返回 504', status: 'accepted', affects: ['src/auth/login.js'], anchor: 'adr:D7' },
    ],
    openQuestions: [
      { id: 'Q1', text: '重试次数是否需要配置？', blocking: false, anchor: 'evt:' + EV_OPEN + '#q1' },
    ],
    attempts: [
      { id: 'T1', text: '把超时改成 10 秒', reason: '与需求冲突', outcome: 'rejected', anchor: 't:' + EV_OPEN + '/T1' },
    ],
    artifacts: [
      { path: 'src/auth/login.js', sha256: h('artifact-login'), anchor: fileAnchor },
    ],
    filesInPlay: [
      { path: 'src/auth/login.js', change: 'modified', anchor: fileAnchor },
    ],
    nextActions: [
      { id: 'next-1', text: '运行超时测试', anchor: 'state:next#1' },
    ],
    causal: {
      openEvent: EV_OPEN,
      lastCheckpoint: EV_CKPT,
      resumeOf: ckpt('t1'),
      frames: [frame('t1')],
      leases: [lease('l1')],
    },
    gaps: [
      { id: 'g1', kind: 'missing-evidence', text: '尚无超时测试结果', accepted: false, anchor: 'evt:' + EV_OPEN + '#g1' },
      {
        id: 'g2', kind: 'accepted-omission', text: '暂不覆盖移动端', accepted: true,
        acceptReason: '本期不含移动端', anchor: 'evt:' + EV_OPEN + '#g2',
      },
    ],
    budget: { pinnedTokens: 320, frameTokens: 900, cost: 12 },
  };
}

function taskStateSamples() {
  const base = buildTaskState();
  const valid = [v('checkpointed-task', base)];
  const invalid = [
    bad('checkpointed-without-checkpoint', 'LIFECYCLE_MISMATCH', mutate(base, (d) => { d.lifecycle.checkpointId = null; })),
    bad('created-with-checkpoint', 'LIFECYCLE_MISMATCH', mutate(base, (d) => {
      d.lifecycle.state = 'created';
      d.lifecycle.checkpointId = ckpt('t1');
    })),
    bad('unknown-lifecycle-state', 'UNKNOWN_STATE', mutate(base, (d) => { d.lifecycle.state = 'zombie'; })),
    bad('bad-anchor', 'BAD_ANCHOR', mutate(base, (d) => { d.goal.anchor = 'goal:fix-login'; })),
    bad('accepted-gap-without-reason', 'ACCEPT_REASON_MISSING', mutate(base, (d) => { delete d.gaps[1].acceptReason; })),
    bad('dangling-plan-dep', 'DANGLING_DEP', mutate(base, (d) => { d.plan.nodes[1].deps = ['n9']; })),
    bad('unanchored-goal', 'UNANCHORED', mutate(base, (d) => { delete d.goal.anchor; })),
    bad('bad-checkpoint-format', 'CHECKPOINT_FORMAT', mutate(base, (d) => { d.lifecycle.checkpointId = 'ckpt_bad'; })),
    bad('bad-budget-type', 'FIELD_TYPE', mutate(base, (d) => { d.budget.cost = 'twelve'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.epistemic = {}; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 8. continuity-certificate/v1
// ============================================================

function buildContinuityCert() {
  const doc = {
    schema: 'continuity-certificate/v1',
    certificateId: '',
    taskId: T1,
    checkpointId: ckpt('t1'),
    frameId: frame('t1'),
    snapshot: { sourceSnapshotHash: h('snap-source') },
    profile: { id: 'claude-sonnet-4.5', contextWindow: 200000, tokenizer: 'codepoint-estimate-v1' },
    model: { name: 'claude-sonnet-4.5', adapter: 'stub', callId: 'call_01' },
    questions: [
      {
        id: 'q1', kind: 'hard-constraint', text: '本任务的硬约束是什么？',
        sourceAnchors: ['evt:' + EV_OPEN + '#c1'], expectedAnchors: ['evt:' + EV_OPEN + '#c1'], minCitations: 1,
      },
      {
        id: 'q2', kind: 'next-step', text: '下一步应该做什么？',
        sourceAnchors: ['state:next#1'], expectedAnchors: ['state:next#1'], minCitations: 1,
      },
    ],
    answers: [
      { questionId: 'q1', text: '登录超过 5 秒必须返回 504。', citedAnchors: ['evt:' + EV_OPEN + '#c1'], answerHash: h('answer-q1') },
      { questionId: 'q2', text: '运行超时测试。', citedAnchors: ['state:next#1'], answerHash: h('answer-q2') },
    ],
    verification: {
      result: 'pass',
      checks: CONT_RULES.map((rule) => ({ rule, ok: true })),
      failures: [],
    },
    semanticReview: null,
    issuedAt: '2026-12-19T10:30:00+08:00',
    issuer: 'contextpocket/continuity-kernel',
  };
  delete doc.certificateId;
  doc.certificateId = 'cert_' + sha256Hex(canonicalJson(doc)).slice(0, 24);
  return doc;
}

function continuityCertSamples() {
  const base = buildContinuityCert();
  const valid = [v('pass-with-citations', base)];
  const invalid = [
    bad('pass-with-failed-check', 'RESULT_MISMATCH', mutate(base, (d) => { d.verification.checks[0].ok = false; })),
    bad('citation-out-of-scope', 'CITATION_OUT_OF_SCOPE', mutate(base, (d) => {
      d.answers[0].citedAnchors = ['evt:' + EV_OPEN + '#c1', 'evt:' + EV_OPEN + '#elsewhere'];
    })),
    bad('group-cover-failed', 'GROUP_COVER_FAILED', mutate(base, (d) => {
      d.questions[0].expectedAnchors = ['evt:' + EV_OPEN + '#c1', 'state:next#1'];
      d.questions[0].minCitations = 2;
    })),
    bad('missing-answer', 'MISSING_ANSWER', mutate(base, (d) => { d.answers.pop(); })),
    bad('check-set-incomplete', 'CHECK_SET', mutate(base, (d) => { d.verification.checks = d.verification.checks.slice(0, 5); })),
    bad('certificate-id-tampered', 'CERT_ID_MISMATCH', mutate(base, (d) => { d.certificateId = cert('other'); })),
    bad('semantic-review-shape', 'SEMANTIC_REVIEW_SHAPE', mutate(base, (d) => { d.semanticReview = { by: 'human' }; })),
    bad('duplicate-question', 'DUPLICATE_QUESTION', mutate(base, (d) => { d.questions.push(clone(d.questions[0])); })),
    bad('unknown-question-answer', 'UNKNOWN_QUESTION', mutate(base, (d) => { d.answers[0].questionId = 'q9'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.understandingProof = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 9. memory-op/v1
// ============================================================

const OP_ASSERT_CLAIM = {
  schema: 'memory-op/v1',
  kind: 'assert-claim',
  target: 'claim:login-timeout',
  value: { text: '登录超时应返回 504', strength: 'weak' },
  anchors: ['api/requirements.md#R1'],
  files: ['src/auth/login.js'],
  reason: 'derived from requirements.md#R1',
  actor: AG1,
};

const OP_ADD_EVIDENCE = {
  schema: 'memory-op/v1',
  kind: 'add-evidence',
  target: 'claim:login-timeout',
  value: { polarity: 'support', strength: 'weak' },
  evidence: [EV_REQ],
  anchors: ['api/requirements.md#R1'],
  files: ['tests/timeout.test.js'],
  reason: 'ingested requirement event supports claim',
  actor: AG1,
};

const OP_UNLINK = {
  schema: 'memory-op/v1',
  kind: 'unlink',
  target: 'claim:login-timeout',
  value: { from: 'claim:login-timeout', to: 'decision:504', type: 'implements' },
  seenTags: ['rel:implements@1'],
  reason: 'relation no longer holds',
  actor: AG1,
};

const OP_RUN = run('run-1');
const OP_TID = testIdOf(OP_RUN, 'tests/timeout', 'returns 504 after 5s');

const OP_RECORD_TEST = {
  schema: 'memory-op/v1',
  kind: 'record-test',
  target: 'test:timeout',
  value: {
    runId: OP_RUN,
    testId: OP_TID,
    result: 'passed',
    artifactDigest: h('junit-report'),
    sourceFile: 'tests/timeout.test.js',
    sourceHash: h('test-source'),
  },
  evidence: [OP_RUN],
  anchors: ['tests/timeout.test.js#L12'],
  files: ['tests/timeout.test.js'],
  actor: AG1,
};

const OP_CLAIM_LEASE = {
  schema: 'memory-op/v1',
  kind: 'claim-lease',
  target: 'lease:l1',
  value: { leaseId: lease('l1'), agentId: AG1, expiresAt: '2026-12-19T13:00:00+08:00' },
  actor: AG1,
};

const OP_RESOLVE_CONFLICT = {
  schema: 'memory-op/v1',
  kind: 'resolve-conflict',
  target: 'conflict:mc_01',
  value: { conflictId: 'mc_01', resolution: 'choose-a', reason: 'R1 优先' },
  actor: OWNER,
};

const OP_ASSERT_NOTE = {
  schema: 'memory-op/v1',
  kind: 'assert-note',
  target: 'task:t1',
  value: '等待超时测试补全',
  actor: AG1,
};

function memoryOpSamples() {
  const valid = [
    v('assert-claim-anchored', OP_ASSERT_CLAIM),
    v('add-evidence', OP_ADD_EVIDENCE),
    v('unlink-with-seen-tag', OP_UNLINK),
    v('record-test', OP_RECORD_TEST),
    v('claim-lease', OP_CLAIM_LEASE),
    v('resolve-conflict', OP_RESOLVE_CONFLICT),
    v('assert-note-string-value', OP_ASSERT_NOTE),
  ];
  const invalid = [
    bad('unknown-kind', 'UNKNOWN_KIND', mutate(OP_ASSERT_CLAIM, (d) => { d.kind = 'delete-all'; })),
    bad('float-in-value', 'FLOAT_FORBIDDEN', mutate(OP_ASSERT_CLAIM, (d) => { d.value.score = 0.9; })),
    bad('unanchored-strong-claim', 'UNANCHORED_CLAIM', mutate(OP_ASSERT_CLAIM, (d) => {
      delete d.anchors;
      d.value.strength = 'strong';
    })),
    bad('unlink-without-seen-tag', 'UNLINK_WITHOUT_SEEN_TAG', mutate(OP_UNLINK, (d) => { delete d.seenTags; })),
    bad('unsafe-file-path', 'BAD_PATH', mutate(OP_ASSERT_CLAIM, (d) => { d.files = ['../etc/passwd']; })),
    bad('bad-approve-actor-kind', 'BAD_ACTOR', {
      schema: 'memory-op/v1',
      kind: 'approve',
      target: 'change:ch_01',
      value: { changeId: 'ch_01', actor: OWNER, kind: 'robot' },
    }),
    bad('record-test-bad-run', 'BAD_VALUE', mutate(OP_RECORD_TEST, (d) => { d.value.runId = 'run_bad'; })),
    bad('missing-target', 'BAD_TARGET', mutate(OP_ASSERT_NOTE, (d) => { d.target = ''; })),
    bad('add-evidence-without-evidence', 'BAD_VALUE', mutate(OP_ADD_EVIDENCE, (d) => { d.evidence = []; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(OP_ASSERT_NOTE, (d) => { d.vector = [0, 1]; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 10. journal-event/v1
// ============================================================

function buildJournalEvent() {
  const writerId = AG1;
  const seq = 2;
  const ctx = { [AG1]: 1, [AG2]: 3 };
  const base = h('base-snapshot');
  const op = OP_ASSERT_CLAIM;
  const eventId = 'evt_' + sha256Hex(canonicalJson({ writerId, seq, ctx, base, op })).slice(0, 24);
  return {
    schema: 'journal-event/v1',
    eventId,
    writerId,
    seq,
    ctx,
    base,
    leaseId: lease('l1'),
    capId: cap('c1'),
    recordedAt: '2026-12-19T10:02:00+08:00',
    prevEventHash: h('prev-event'),
    op,
    eventSig: { alg: 'Ed25519', keyId: KP_OWNER.keyId, sig: shapeSig('journal-1') },
  };
}

function journalEventSamples() {
  const base = buildJournalEvent();
  const valid = [v('second-event-for-agent', base)];
  const invalid = [
    bad('event-id-mismatch', 'EVENT_ID_MISMATCH', mutate(base, (d) => { d.eventId = evt('other'); })),
    bad('ctx-not-closed', 'BAD_CTX', mutate(base, (d) => { d.ctx[AG1] = 5; })),
    bad('seq-zero', 'BAD_SEQ', mutate(base, (d) => { d.seq = 0; })),
    bad('bad-prev-hash', 'SHARD_CHAIN_FORMAT', mutate(base, (d) => { d.prevEventHash = 'not-a-hash'; })),
    bad('invalid-op', 'INVALID_OP', mutate(base, (d) => { d.op = { schema: 'memory-op/v1', kind: 'nope', target: 'x', value: null }; })),
    bad('bad-signature-shape', 'BAD_SIGNATURE', mutate(base, (d) => { d.eventSig.sig = 'short'; })),
    bad('bad-recorded-at', 'BAD_TIME', mutate(base, (d) => { d.recordedAt = '2026-12-19 10:02'; })),
    bad('bad-writer-id', 'BAD_ID', mutate(base, (d) => { d.writerId = 'robot'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.wallClockOrder = 1; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 11. merge-plan/v1
// ============================================================

function buildMergePlan() {
  const e = EV_MERGE;
  const doc = {
    schema: 'merge-plan/v1',
    kernelVersion: 'merge-kernel/1',
    base: {
      snapshotDigest: h('base-snapshot'),
      frontier: { [AG1]: 3, [AG2]: 1 },
      seen: [evt('seen-0')],
    },
    input: {
      eventIds: [e.e1, e.e2, e.e3, e.e4, e.e5, e.e6],
      opsDigest: h('ops-digest'),
      eventCount: 6,
    },
    order: [e.e1, e.e2, e.e3, e.e4],
    actions: [
      { eventId: e.e1, action: 'append-block', target: 'inbox/agents/' + AG1 + '.md', details: { block: 'T1' } },
      { eventId: e.e2, action: 'append-block', target: 'inbox/agents/' + AG2 + '.md', details: { block: 'T1' } },
      { eventId: e.e3, action: 'changeset', target: 'requirements.md', details: { changeId: 'ch_01' } },
      { eventId: e.e4, action: 'conflict', target: 'claim:login-timeout', details: { conflictId: 'mc_01' } },
    ],
    conflicts: [
      {
        conflictId: 'mc_01',
        kind: 'divergent-assert',
        target: 'claim:login-timeout',
        witnessEventIds: [e.e2, e.e4],
        sides: [
          { ref: 'evt:' + e.e2, digest: h('side-a') },
          { ref: 'evt:' + e.e4, digest: h('side-b') },
        ],
        rule: 'divergent-assert/v1',
        resolution: 'pending',
      },
    ],
    rejects: [
      { eventId: e.e5, code: 'SCOPE_VIOLATION', message: 'writer may not edit requirements.md' },
    ],
    pending: [
      { eventId: e.e6, missingDeps: ['evt:' + evt('missing-dep')] },
    ],
    conservation: { input: 6, applied: 2, changesets: 1, conflicts: 1, rejects: 1, pending: 1 },
    tentative: false,
    assumptions: ['recordedAt is display-only; causal order is derived from ctx closure'],
  };
  doc.planId = 'plan_' + sha256Hex(canonicalJson(doc)).slice(0, 16);
  return doc;
}

function mergePlanSamples() {
  const base = buildMergePlan();
  const valid = [v('mixed-plan-with-conflict-reject-pending', base)];
  const invalid = [
    bad('conservation-mismatch', 'CONSERVATION_MISMATCH', mutate(base, (d) => { d.conservation.applied = 3; })),
    bad('reject-in-order', 'ORDER_MISMATCH', mutate(base, (d) => { d.order.push(EV_MERGE.e5); })),
    bad('unknown-action', 'UNKNOWN_ACTION', mutate(base, (d) => { d.actions[0].action = 'drop'; })),
    bad('unknown-conflict-kind', 'UNKNOWN_CONFLICT', mutate(base, (d) => { d.conflicts[0].kind = 'mystery'; })),
    bad('witness-not-in-input', 'WITNESS_MISSING', mutate(base, (d) => {
      d.conflicts[0].witnessEventIds = [evt('not-in-input')];
    })),
    bad('conflict-single-side', 'BAD_CONFLICT_SIDES', mutate(base, (d) => {
      d.conflicts[0].sides = [d.conflicts[0].sides[0]];
    })),
    bad('plan-id-tampered', 'PLAN_ID_MISMATCH', mutate(base, (d) => { d.planId = plan('other'); })),
    bad('dangling-action-event', 'DANGLING_EVENT', mutate(base, (d) => { d.actions[0].eventId = evt('ghost'); })),
    bad('conflict-count-mismatch', 'CONSERVATION_MISMATCH', mutate(base, (d) => { d.conflicts = []; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.autoMerge = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 12. merge-proof/v1
// ============================================================

function buildMergeProof() {
  const ids = [evt('mp-1'), evt('mp-2'), evt('mp-3')].sort();
  const doc = {
    schema: 'merge-proof/v1',
    kernelVersion: 'merge-kernel/1',
    baseDigest: h('mp-base'),
    opsDigest: h('mp-ops'),
    eventIds: ids,
    ruleTrace: [
      { rule: 'monotone-join', target: 'claim:login-timeout', witnessIds: [ids[0]] },
      { rule: 'conflict-detect', target: 'claim:login-timeout', witnessIds: [ids[1], ids[2]] },
      { rule: 'stale-base-ok', target: 'claim:retry-count', witnessIds: [] },
      { rule: 'retract-wins', target: 'claim:old-timeout', witnessIds: [ids[2]] },
    ],
    outputDigest: h('mp-output'),
    prevLedgerHash: null,
    verification: { method: 'replay', ok: true },
  };
  doc.proofDigest = digestOf(doc);
  return doc;
}

function mergeProofSamples() {
  const base = buildMergeProof();
  const valid = [v('replay-verified', base)];
  const invalid = [
    bad('event-order-unsorted', 'EVENT_ORDER', mutate(base, (d) => {
      d.eventIds = [d.eventIds[1], d.eventIds[0], d.eventIds[2]];
    })),
    bad('unknown-rule', 'BAD_RULE', mutate(base, (d) => { d.ruleTrace[0].rule = 'magic'; })),
    bad('conflict-detect-no-witness', 'WITNESS_MISSING', mutate(base, (d) => { d.ruleTrace[1].witnessIds = []; })),
    bad('witness-not-listed', 'WITNESS_MISSING', mutate(base, (d) => { d.ruleTrace[0].witnessIds = [evt('unlisted')]; })),
    bad('proof-digest-tampered', 'PROOF_ID_MISMATCH', mutate(base, (d) => { d.proofDigest = h('other'); })),
    bad('bad-event-id', 'BAD_EVENT_ID', mutate(base, (d) => { d.eventIds = [d.eventIds[0], 'evt_bad', d.eventIds[2]]; })),
    bad('bad-prev-ledger-hash', 'BAD_HASH', mutate(base, (d) => { d.prevLedgerHash = 'nope'; })),
    bad('bad-verification-shape', 'FIELD_TYPE', mutate(base, (d) => { d.verification = { method: 'trust-me', ok: true }; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.complete = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 13. agent-cap/v1
// ============================================================

function buildRootCap() {
  return {
    schema: 'agent-cap/v1',
    capId: cap('root'),
    parentCapId: null,
    leaseId: lease('l1'),
    issuer: { actorId: OWNER, kind: 'human', keyId: KP_OWNER.keyId },
    subject: { agentId: AG1, actorId: AG1, role: 'implementer' },
    taskId: T1,
    scope: {
      pockets: ['api'],
      read: { pages: ['log.md'], globs: ['src/**'], exclude: ['**/.env'] },
      write: {
        shard: 'inbox/agents/' + AG1 + '.md',
        files: ['src/auth/login.js'],
        claims: ['claim:login-timeout'],
        eventTypes: ['assert-note', 'assert-claim'],
      },
      merge: { allow: false, targets: [], requiresApproval: true },
      readOnly: ['log.md'],
    },
    trust: { domain: 'td:acme', ceiling: 'team', canImport: false },
    budget: { events: 50, bytes: 65536, tokens: 20000, toolCalls: 100 },
    validity: {
      notBefore: '2026-12-19T09:00:00+08:00',
      expiresAt: '2026-12-19T13:00:00+08:00',
      maxDepth: 1,
      delegable: true,
    },
    base: { snapshotId: h('base-snapshot'), frameId: frame('t1') },
    caveats: [{ type: 'require-human-approval', targets: ['requirements.md'] }],
    revocation: { minEpoch: 0, ledger: 'review-ledger.jsonl' },
    createdAt: '2026-12-19T09:00:00+08:00',
    signature: { alg: 'Ed25519', keyId: KP_OWNER.keyId, sig: shapeSig('cap-root') },
  };
}

function buildDelegatedCap() {
  return {
    schema: 'agent-cap/v1',
    capId: cap('delegated'),
    parentCapId: cap('root'),
    leaseId: lease('l2'),
    issuer: { actorId: AG1, kind: 'agent', keyId: KP_AGENT.keyId },
    subject: { agentId: AG2, role: 'tester' },
    taskId: T1,
    scope: {
      pockets: ['api'],
      read: { pages: ['log.md'], globs: ['tests/**'], exclude: [] },
      write: {
        shard: 'inbox/agents/' + AG2 + '.md',
        files: ['tests/timeout.test.js'],
        claims: [],
        eventTypes: ['assert-note', 'record-test'],
      },
      merge: { allow: false, targets: [], requiresApproval: true },
      readOnly: ['log.md'],
    },
    trust: { domain: 'td:acme', ceiling: 'team', canImport: false },
    budget: { events: 20, bytes: 16384, tokens: 8000, toolCalls: 40 },
    validity: {
      notBefore: '2026-12-19T09:10:00+08:00',
      expiresAt: '2026-12-19T11:00:00+08:00',
      maxDepth: 0,
      delegable: false,
    },
    base: { snapshotId: h('base-snapshot'), frameId: frame('t1') },
    caveats: [],
    revocation: { minEpoch: 0, ledger: 'review-ledger.jsonl' },
    createdAt: '2026-12-19T09:10:00+08:00',
    signature: { alg: 'Ed25519', keyId: KP_AGENT.keyId, sig: shapeSig('cap-delegated') },
  };
}

function agentCapSamples() {
  const root = buildRootCap();
  const delegated = buildDelegatedCap();
  const valid = [v('human-root-cap', root), v('agent-delegated-cap', delegated)];
  const invalid = [
    bad('root-issued-by-agent', 'CAP_NO_ROOT', mutate(root, (d) => {
      d.issuer = { actorId: AG1, kind: 'agent', keyId: KP_AGENT.keyId };
      d.signature.keyId = KP_AGENT.keyId;
    })),
    bad('shard-mismatch', 'BAD_SHARD', mutate(root, (d) => {
      d.scope.write.shard = 'inbox/agents/' + AG2 + '.md';
    })),
    bad('signature-key-mismatch', 'BAD_SIGNATURE', mutate(root, (d) => {
      d.signature.keyId = KP_AGENT.keyId;
    })),
    bad('missing-signature', 'MISSING_SIGNATURE', mutate(root, (d) => { delete d.signature; })),
    bad('issuer-kind-mismatch', 'BAD_ISSUER', mutate(root, (d) => { d.issuer.kind = 'agent'; })),
    bad('expires-before-notbefore', 'BAD_TIME', mutate(root, (d) => {
      d.validity.expiresAt = '2026-12-19T08:00:00+08:00';
    })),
    bad('unknown-trust-ceiling', 'UNKNOWN_TRUST', mutate(root, (d) => { d.trust.ceiling = 'root'; })),
    bad('approval-caveat-without-targets', 'CAVEAT_TYPE', mutate(root, (d) => {
      d.caveats = [{ type: 'require-human-approval' }];
    })),
    bad('bad-cap-id', 'BAD_ID', mutate(root, (d) => { d.capId = 'cap_bad'; })),
    bad('bad-subject-role', 'BAD_SUBJECT', mutate(root, (d) => { d.subject.role = 'admin'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(root, (d) => { d.delegationDepth = 1; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 14. agent-result/v1
// ============================================================

const RES_RUN_AGENT = run('agent-run-1');
const RES_RUN_HOST = run('host-run-1');
const RES_TID_PASS = testIdOf(RES_RUN_AGENT, 'tests/timeout', 'returns 504 after 5s');
const RES_TID_SKIP = testIdOf(RES_RUN_AGENT, 'tests/session', 'refreshes token');

function buildAgentResult() {
  return {
    schema: 'agent-result/v1',
    resultId: 'res_' + sha256Hex('cp4-result:agent-1').slice(0, 16),
    taskId: T1,
    agentId: AG1,
    capId: cap('root'),
    baseSnapshotId: h('base-snapshot'),
    status: 'completed',
    summary: '补齐了登录超时返回 504 的实现与测试',
    claims: [
      { id: 'c1', text: '登录请求超过 5 秒返回 504', anchors: ['evt:' + EV_OPEN + '#c1'], strength: 'weak' },
      { id: 'c2', text: '移动端也可能受影响（推测）', anchors: [], strength: 'inferred' },
    ],
    artifacts: [
      { path: 'src/auth/login.js', sha256: h('artifact-login'), change: 'modified' },
    ],
    proposedChanges: [
      { changeId: 'ch_01', target: 'requirements.md', diffHash: h('diff-ch-01'), summary: '补充超时错误码说明' },
    ],
    testsRun: [
      {
        testId: RES_TID_PASS,
        runId: RES_RUN_AGENT,
        reportFile: 'reports/junit.xml',
        artifactDigest: h('junit-artifact'),
        sourceFile: 'tests/timeout.test.js',
        sourceHash: h('test-source'),
        claimedResult: 'passed',
        verification: 'host-verified',
        verifiedBy: 'host:runner-1',
        hostRunId: RES_RUN_HOST,
      },
      {
        testId: RES_TID_SKIP,
        runId: RES_RUN_AGENT,
        reportFile: 'reports/junit.xml',
        artifactDigest: h('junit-artifact'),
        sourceFile: 'tests/session.test.js',
        sourceHash: h('test-source-2'),
        claimedResult: 'skipped',
        verification: 'pending',
      },
    ],
    blockedBy: [],
    notes: '未修改 requirements.md，仅提交变更提案',
    createdAt: '2026-12-19T10:20:00+08:00',
  };
}

function agentResultSamples() {
  const base = buildAgentResult();
  const valid = [v('completed-with-host-verified-test', base)];
  const invalid = [
    bad('self-reported-result-field', 'SELF_REPORTED_PASS', mutate(base, (d) => { d.testsRun[0].result = 'passed'; })),
    bad('unanchored-strong-claim', 'UNANCHORED_CLAIM', mutate(base, (d) => { d.claims[1].strength = 'strong'; })),
    bad('host-verified-without-host-run', 'VERIFICATION_MISSING', mutate(base, (d) => { delete d.testsRun[0].hostRunId; })),
    bad('unknown-status', 'UNKNOWN_STATUS', mutate(base, (d) => { d.status = 'done'; })),
    bad('unsafe-artifact-path', 'BAD_PATH', mutate(base, (d) => { d.artifacts[0].path = '../escape.js'; })),
    bad('bad-test-id', 'BAD_TESTS_RUN', mutate(base, (d) => { d.testsRun[1].testId = 'test:bad'; })),
    bad('bad-base-snapshot', 'BAD_HASH', mutate(base, (d) => { d.baseSnapshotId = 'snap'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.approved = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 15. actor/v1
// ============================================================

function buildHumanActor() {
  return {
    schema: 'actor/v1',
    actorId: OWNER,
    kind: 'human',
    displayName: '口袋主人',
    roles: ['owner', 'reviewer'],
    trustDomain: 'td:acme',
    keyId: KP_OWNER.keyId,
    publicKey: KP_OWNER.publicKey,
    parentActorId: null,
    createdAt: '2026-12-19T08:00:00+08:00',
    signature: {
      alg: 'Ed25519',
      keyId: KP_OWNER.keyId,
      sig: signText(KP_OWNER, 'CP-ACTOR-V1\n' + OWNER + '\n' + KP_OWNER.publicKey),
    },
  };
}

function buildAgentActor() {
  return {
    schema: 'actor/v1',
    actorId: AG1,
    kind: 'agent',
    displayName: '实现者子智能体',
    roles: ['contributor'],
    trustDomain: 'td:acme',
    keyId: KP_AGENT.keyId,
    publicKey: KP_AGENT.publicKey,
    parentActorId: OWNER,
    createdAt: '2026-12-19T08:05:00+08:00',
    signature: {
      alg: 'Ed25519',
      keyId: KP_AGENT.keyId,
      sig: signText(KP_AGENT, 'CP-ACTOR-V1\n' + AG1 + '\n' + KP_AGENT.publicKey),
    },
  };
}

function actorSamples() {
  const humanActor = buildHumanActor();
  const agentActor = buildAgentActor();
  const valid = [v('human-owner-signed', humanActor), v('agent-contributor-signed', agentActor)];
  const invalid = [
    bad('kind-prefix-mismatch', 'KIND_MISMATCH', mutate(humanActor, (d) => { d.kind = 'agent'; })),
    bad('unknown-role', 'UNKNOWN_ROLE', mutate(humanActor, (d) => { d.roles = ['owner', 'admin']; })),
    bad('duplicate-role', 'DUPLICATE_ROLE', mutate(humanActor, (d) => { d.roles = ['owner', 'owner']; })),
    bad('keyid-without-publickey', 'BAD_KEY', mutate(humanActor, (d) => { delete d.publicKey; })),
    bad('signature-key-mismatch', 'BAD_SIGNATURE', mutate(humanActor, (d) => { d.signature.keyId = KP_AGENT.keyId; })),
    bad('bad-created-at', 'BAD_TIME', mutate(humanActor, (d) => { d.createdAt = 'yesterday'; })),
    bad('short-public-key', 'BAD_KEY', mutate(humanActor, (d) => { d.publicKey = 'short'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(humanActor, (d) => { d.email = 'owner@example.com'; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 16. provider-abi/v1
// ============================================================

const PROVIDER_MANIFEST = {
  abi: 'provider-abi/v1',
  id: 'test.verifies',
  version: '1.0.0',
  entry: 'providers/test-verifies/index.js',
  runtime: 'node',
  inputs: [{ role: 'tests', glob: 'tests/**/*.test.js', maxBytes: 1048576 }],
  outputs: { nodeTypes: ['Test'], edgeTypes: ['verifies'] },
  deterministic: true,
  maxStrength: 'weak',
  sandbox: 'worker',
  limits: { timeoutMs: 5000, maxNodes: 500, maxEdges: 500, maxOutputBytes: 262144, maxRssMb: 128 },
};

function providerAbiSamples() {
  const base = PROVIDER_MANIFEST;
  const valid = [v('test-verifies-provider', base)];
  const invalid = [
    bad('digest-in-manifest', 'MANIFEST_DIGEST_FORBIDDEN', mutate(base, (d) => { d.digest = h('provider'); })),
    bad('non-deterministic', 'NOT_DETERMINISTIC', mutate(base, (d) => { d.deterministic = false; })),
    bad('verified-strength-forbidden', 'UNKNOWN_STRENGTH', mutate(base, (d) => { d.maxStrength = 'verified'; })),
    bad('unknown-output-node-type', 'BAD_OUTPUTS', mutate(base, (d) => { d.outputs.nodeTypes = ['Unicorn']; })),
    bad('unknown-output-edge-type', 'BAD_OUTPUTS', mutate(base, (d) => { d.outputs.edgeTypes = ['teleports']; })),
    bad('bad-sandbox', 'BAD_SANDBOX', mutate(base, (d) => { d.sandbox = 'process'; })),
    bad('bad-id', 'BAD_ID', mutate(base, (d) => { d.id = 'Test_Verifies'; })),
    bad('unsafe-entry', 'BAD_ENTRY', mutate(base, (d) => { d.entry = '../evil.js'; })),
    bad('zero-timeout', 'BAD_LIMITS', mutate(base, (d) => { d.limits.timeoutMs = 0; })),
    bad('bad-runtime', 'BAD_RUNTIME', mutate(base, (d) => { d.runtime = 'deno'; })),
    bad('bad-inputs', 'BAD_INPUTS', mutate(base, (d) => { d.inputs = [{ role: 'tests', glob: 'tests/**', maxBytes: 0 }]; })),
    bad('bad-abi', 'ABI', mutate(base, (d) => { d.abi = 'provider-abi/v2'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.permissions = ['net']; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 17. test-evidence/v1
// ============================================================

const TE_RUN = run('run-1');
const TE_T1 = testIdOf(TE_RUN, 'tests/timeout', 'returns 504 after 5s');
const TE_T2 = testIdOf(TE_RUN, 'tests/session', 'refreshes token');

function buildTestEvidence() {
  return {
    schema: 'test-evidence/v1',
    runId: TE_RUN,
    actor: AG1,
    artifactDigest: h('junit-artifact'),
    sourceFile: 'reports/junit.xml',
    sourceHash: h('junit-source'),
    format: 'junit',
    recordedAt: '2026-12-19T10:15:00+08:00',
    tests: [
      { classname: 'tests/timeout', name: 'returns 504 after 5s', result: 'passed', durationMs: 12, testId: TE_T1 },
      { classname: 'tests/session', name: 'refreshes token', result: 'failed', durationMs: null, testId: TE_T2 },
    ],
    coverage: { files: { 'src/auth/login.js': true, 'src/auth/session.js': false } },
    verifies: [{ testId: TE_T1, claimId: 'claim:login-timeout', basis: 'ingested-result' }],
    warnings: [],
  };
}

function testEvidenceSamples() {
  const base = buildTestEvidence();
  const valid = [v('junit-ingested', base)];
  const invalid = [
    bad('test-id-mismatch', 'TEST_ID_MISMATCH', mutate(base, (d) => {
      d.tests[0].testId = testIdOf(TE_RUN, 'other', 'name');
    })),
    bad('verifies-unknown-test', 'UNKNOWN_TEST', mutate(base, (d) => {
      d.verifies[0].testId = testIdOf(TE_RUN, 'ghost', 'test');
    })),
    bad('unknown-format', 'UNKNOWN_FORMAT', mutate(base, (d) => { d.format = 'xunit'; })),
    bad('unsafe-coverage-path', 'BAD_PATH', mutate(base, (d) => { d.coverage.files['../secret'] = true; })),
    bad('unknown-result', 'UNKNOWN_RESULT', mutate(base, (d) => { d.tests[1].result = 'ok'; })),
    bad('bad-verifies-basis', 'BAD_VERIFIES', mutate(base, (d) => { d.verifies[0].basis = 'trust-me'; })),
    bad('bad-recorded-at', 'BAD_TIME', mutate(base, (d) => { d.recordedAt = '2026-12-19'; })),
    bad('bad-run-id', 'BAD_ID', mutate(base, (d) => { d.runId = 'run_bad'; })),
    bad('duplicate-test-id', 'UNKNOWN_TEST', mutate(base, (d) => { d.tests[1].testId = TE_T1; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.passed = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 18. test-select/v1
// ============================================================

const TS_RUN = run('select-run-1');
const TS_T1 = testIdOf(TS_RUN, 'tests/timeout', 'returns 504 after 5s');
const TS_T2 = testIdOf(TS_RUN, 'tests/timeout', 'uses configured retry count');

function buildTestSelect() {
  return {
    schema: 'test-select/v1',
    base: 'main',
    head: 'feat/4.0-m0',
    snapshot: { sourceSnapshotHash: h('snap-source'), graphRoot: h('graph-root') },
    mustRun: [
      {
        testId: TS_T1,
        label: 'timeout returns 504',
        reason: 'ingested verifies edge from src/auth/login.js',
        via: ['src/auth/login.js'],
      },
      {
        testId: TS_T2,
        label: 'retry count',
        reason: 'ingested verifies edge from src/auth/login.js',
        via: ['src/auth/login.js'],
      },
    ],
    unknownCoverage: [{ file: 'src/auth/session.js', reason: 'changed file has no ingested test edge' }],
    skipped: [],
    truncated: false,
    fallback: null,
    confidence: 'medium',
    reason: 'selection derived from ingested verifies edges and changed files',
  };
}

function testSelectSamples() {
  const base = buildTestSelect();
  const fallback = Object.assign(clone(base), {
    mustRun: [],
    unknownCoverage: [],
    skipped: [],
    truncated: true,
    fallback: 'run-all',
    confidence: 'low',
    reason: 'graph snapshot unavailable; fall back to full suite',
  });
  const valid = [v('medium-confidence-selection', base), v('fallback-run-all', fallback)];
  const invalid = [
    bad('fallback-high-confidence', 'BAD_CONFIDENCE', mutate(base, (d) => {
      d.fallback = 'run-all';
      d.confidence = 'high';
    })),
    bad('truncated-high-confidence', 'BAD_CONFIDENCE', mutate(base, (d) => {
      d.truncated = true;
      d.confidence = 'high';
    })),
    bad('duplicate-test-across-lists', 'DUPLICATE_TEST', mutate(base, (d) => {
      d.skipped = [{ testId: TS_T1, label: 'dup', reason: 'dup' }];
    })),
    bad('pass-promise-text', 'PASS_PROMISE', mutate(base, (d) => { d.reason = 'these tests will pass'; })),
    bad('unknown-confidence', 'UNKNOWN_CONFIDENCE', mutate(base, (d) => { d.confidence = 'certain'; })),
    bad('bad-fallback', 'BAD_FALLBACK', mutate(base, (d) => { d.fallback = 'none'; })),
    bad('bad-test-id', 'BAD_TEST_ID', mutate(base, (d) => { d.mustRun[0].testId = 'test:bad'; })),
    bad('missing-reason', 'MISSING_FIELD', mutate(base, (d) => { delete d.mustRun[0].reason; })),
    bad('bad-unknown-coverage-path', 'BAD_PATH', mutate(base, (d) => { d.unknownCoverage[0].file = '../x'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.estimatedPassRate = 1000; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 19. conflict-node/v5
// ============================================================

const CONFLICT_NODE_ID = 'conflict:' + sha256Hex('mc_01').slice(0, 16);

function buildConflictNodeWrapper() {
  const planRef = 'merge-plan:' + plan('merge-1');
  const node = {
    id: CONFLICT_NODE_ID,
    type: 'Conflict',
    contentHash: h('conflict-content'),
    source: planRef,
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
        { ref: 'claim:a', digest: h('side-a'), actor: AG1, trustDomain: 'td:acme' },
        { ref: 'claim:b', digest: h('side-b'), actor: AG2, trustDomain: 'td:acme' },
      ],
      mergeConflictId: 'mc_01',
      planId: plan('merge-1'),
      rule: 'divergent-edit/v1',
    },
    legacyId: null,
    label: '并发修改冲突：超时返回值不一致',
  };
  const edge = (to) => ({
    from: CONFLICT_NODE_ID,
    to,
    type: 'conflicts-with',
    source: planRef,
    evidenceStrength: 'weak',
    scope: 'pocket',
    recordedAt: 19700,
    occurredAt: null,
    span: 'intra',
    basis: 'detected',
    validFrom: null,
    validTo: null,
    provenance: { mergeConflictId: 'mc_01' },
  });
  return {
    schema: 'conflict-node/v5',
    node,
    edges: [edge('claim:a'), edge('claim:b')],
  };
}

function conflictNodeSamples() {
  const base = buildConflictNodeWrapper();
  const resolved = mutate(base, (d) => {
    d.node.status = 'resolved';
    d.node.provenance.resolution = {
      by: OWNER,
      changeId: 'ch_02',
      chosenSide: 'claim:a',
      approvedAt: '2026-12-19T11:00:00+08:00',
    };
    d.edges[0].basis = 'approved';
    d.edges[1].basis = 'approved';
  });
  const valid = [v('open-divergent-edit-conflict', base), v('resolved-conflict', resolved)];
  const invalid = [
    bad('not-conflict-node', 'NOT_CONFLICT', mutate(base, (d) => { d.node.type = 'Claim'; })),
    bad('strong-conflict-evidence', 'WEAK_REQUIRED', mutate(base, (d) => { d.node.evidenceStrength = 'strong'; })),
    bad('single-side', 'SIDES_REQUIRED', mutate(base, (d) => { d.node.provenance.sides = [d.node.provenance.sides[0]]; })),
    bad('resolved-without-resolution', 'RESOLUTION_REQUIRED', mutate(base, (d) => { d.node.status = 'resolved'; })),
    bad('edge-direction', 'EDGE_DIRECTION', mutate(base, (d) => { d.edges[0].from = 'claim:a'; })),
    bad('edge-target-not-side', 'EDGE_TARGET', mutate(base, (d) => { d.edges[0].to = 'claim:unknown'; })),
    bad('edge-type', 'BAD_EDGE', mutate(base, (d) => { d.edges[0].type = 'supports'; })),
    bad('unknown-provenance-kind', 'BAD_PROVENANCE', mutate(base, (d) => { d.node.provenance.kind = 'mystery'; })),
    bad('bad-resolution', 'BAD_RESOLUTION', mutate(resolved, (d) => { delete d.node.provenance.resolution.chosenSide; })),
    bad('unknown-status', 'UNKNOWN_STATUS', mutate(base, (d) => { d.node.status = 'pending'; })),
    bad('strong-edge-evidence', 'WEAK_REQUIRED', mutate(base, (d) => { d.edges[0].evidenceStrength = 'verified'; })),
    bad('bad-edge-span', 'BAD_EDGE', mutate(base, (d) => { d.edges[0].span = 'intergalactic'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.extra = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 20. proof-selection/v1
// ============================================================

function buildProofSelection() {
  const edges = [
    { from: 'claim:a', to: 'decision:d', type: 'supports' },
    { from: 'claim:b', to: 'decision:d', type: 'supports' },
    { from: 'file:f', to: 'claim:a', type: 'affects' },
  ];
  return {
    schema: 'proof-selection/v1',
    policy: 'minimal-sufficient-subgraph/v1',
    roots: ['claim:a'],
    queryDigest: h('query'),
    maxHops: 2,
    closure: { nodes: ['claim:a', 'claim:b', 'decision:d', 'file:f'], edges },
    minimized: { removed: ['claim:b'], verdictUnchanged: true },
    trimmed: [],
    result: { nodes: ['claim:a', 'decision:d', 'file:f'], edges: [edges[0], edges[2]] },
    budget: { maxNodes: 4, maxEdges: 4, usedNodes: 3, usedEdges: 2 },
    deterministic: true,
  };
}

function proofSelectionSamples() {
  const base = buildProofSelection();
  const valid = [v('minimal-sufficient-subgraph', base)];
  const invalid = [
    bad('closure-edge-dangling', 'EDGE_DANGLING', mutate(base, (d) => { d.closure.edges[0].to = 'decision:ghost'; })),
    bad('duplicate-closure-node', 'DUPLICATE_NODE', mutate(base, (d) => {
      d.closure.nodes = ['claim:a', 'claim:a', 'decision:d', 'file:f'];
    })),
    bad('budget-used-mismatch', 'BAD_BUDGET', mutate(base, (d) => { d.budget.usedNodes = 9; })),
    bad('budget-exceeded', 'BUDGET_EXCEEDED', mutate(base, (d) => { d.budget.maxNodes = 2; })),
    bad('removed-still-present', 'REMOVED_PRESENT', mutate(base, (d) => { d.minimized.removed = ['claim:a']; })),
    bad('trimmed-still-present', 'TRIMMED_PRESENT', mutate(base, (d) => {
      d.trimmed = [{ nodeId: 'claim:a', reason: 'budget' }];
    })),
    bad('not-deterministic', 'NOT_DETERMINISTIC', mutate(base, (d) => { d.deterministic = false; })),
    bad('unsorted-nodes', 'NODE_ORDER', mutate(base, (d) => {
      d.closure.nodes = ['claim:b', 'claim:a', 'decision:d', 'file:f'];
    })),
    bad('result-outside-closure', 'FIELD_TYPE', mutate(base, (d) => {
      d.result.nodes = ['claim:a', 'claim:ghost', 'decision:d', 'file:f'];
      d.budget.usedNodes = 4;
    })),
    bad('bad-policy', 'BAD_POLICY', mutate(base, (d) => { d.policy = 'all/v1'; })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(base, (d) => { d.confidence = 'high'; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 21. proof-packet/v1
// ============================================================

function nodeRecord(id, type, key, label, strength) {
  return {
    id,
    type,
    contentHash: h('node:' + key),
    source: 'api/log.md#' + key,
    recordedAt: 19700,
    occurredAt: null,
    validFrom: null,
    validTo: null,
    scope: 'pocket',
    status: 'active',
    evidenceStrength: strength,
    provenance: { origin: 'memory-ir', key },
    legacyId: null,
    label,
  };
}

function edgeRecord(from, to, type, key) {
  return {
    from,
    to,
    type,
    source: 'api/log.md#' + key,
    evidenceStrength: 'strong',
    scope: 'pocket',
    recordedAt: 19700,
    occurredAt: null,
    span: 'intra',
    basis: 'declared',
    validFrom: null,
    validTo: null,
    provenance: { origin: 'memory-ir', key },
  };
}

function cmpStr(a, b) {
  if (a === b) return 0;
  return String(a) < String(b) ? -1 : 1;
}

function buildProofPacket() {
  const nodes = [
    nodeRecord('claim:login-timeout', 'Claim', 'claim-login-timeout', '登录请求超过 5 秒必须返回 504', 'strong'),
    nodeRecord('decision:504', 'Decision', 'decision-504', '超时统一返回 504', 'strong'),
    nodeRecord('event:open', 'Event', 'event-open', '任务开启', 'weak'),
    nodeRecord('file:src/auth/login.js', 'File', 'file-login', '登录入口文件', 'weak'),
    nodeRecord('test:timeout', 'Test', 'test-timeout', '登录超时测试', 'weak'),
  ];
  nodes.sort((a, b) => compareNodeId(a.id, b.id));

  const edges = [
    edgeRecord('claim:login-timeout', 'claim:external-1', 'depends-on', 'edge-ext'),
    edgeRecord('claim:login-timeout', 'decision:504', 'implements', 'edge-impl'),
    edgeRecord('file:src/auth/login.js', 'test:timeout', 'verifies', 'edge-verifies-file'),
    edgeRecord('test:timeout', 'claim:login-timeout', 'verifies', 'edge-verifies-claim'),
  ];
  edges.sort((a, b) => cmpStr(a.from, b.from) || cmpStr(a.to, b.to) || cmpStr(a.type, b.type));

  const leaves = buildLeaves(nodes, edges);
  const root = merkleRoot(leaves.map((leaf) => leaf.hash));
  const leafCount = leaves.length;

  const proofs = nodes.map((node) => {
    const p = inclusionProof(leaves, node.id);
    return {
      kind: 'inclusion',
      nodeId: node.id,
      artifact: {
        schema: 'graph-proof/v1',
        canonicalization: 'canonicalization/v3',
        graphSchema: 'node-graph/v5',
        kind: 'inclusion',
        nodeId: node.id,
        root: p.root,
        leafCount,
        index: p.index,
        leafHash: p.leafHash,
        siblings: p.siblings,
      },
    };
  });

  const redactedId = 'claim:secret-token';
  const ex = exclusionProof(leaves, redactedId);
  const redactions = [{
    nodeId: redactedId,
    reason: 'secret',
    exclusionProof: {
      schema: 'graph-proof/v1',
      canonicalization: 'canonicalization/v3',
      graphSchema: 'node-graph/v5',
      kind: 'exclusion',
      nodeId: redactedId,
      root: ex.root,
      leafCount,
      predecessor: ex.predecessor,
      successor: ex.successor,
    },
  }];

  const frameBody = {
    frameId: frame('packet'),
    schema: 'context-frame/v1',
    backend: 'proof-packet',
    cgl: 1,
    pages: [{ pageId: 'pg_pinned', kind: 'pinned', tokens: 64, truncated: false, obligationIds: [] }],
    coverage: { total: 0, covered: 0, missing: 0, verdict: 'complete' },
  };
  const sessionBody = {
    taskId: T1,
    schema: 'session-capsule/v1',
    summary: '登录超时修复任务',
    nextActions: ['运行超时测试'],
  };

  const unsigned = {
    packetVersion: 'proof-packet/v1',
    graphSchema: 'node-graph/v5',
    workspaceSchema: 'workspace-graph/v6',
    canonicalization: 'canonicalization/v3',
    graphRoot: root,
    leafCount,
    sourceGraphRoot: h('source-graph-root'),
    sourceLeafCount: leafCount + 1,
    createdAt: '2026-12-19T10:45:00+08:00',
    issuer: {
      actorId: OWNER,
      displayName: '口袋主人',
      workspace: 'ws:acme',
      pockets: ['api'],
    },
    scope: {
      pockets: ['api'],
      asOf: '2026-12-19',
      includeDerived: false,
      trustDomains: ['td:acme'],
    },
    selection: {
      policy: 'minimal-sufficient-subgraph/v1',
      roots: ['claim:login-timeout'],
      queryDigest: h('query'),
      maxHops: 2,
      budget: { maxNodes: 20, maxEdges: 40 },
      trimmed: [],
    },
    externalRefs: [
      { id: 'claim:external-1', kind: 'claim', reason: 'referenced claim outside this packet' },
    ],
    nodes,
    edges,
    proofs,
    redactions,
    frames: [{
      frameId: frameBody.frameId,
      schema: 'context-frame/v1',
      body: frameBody,
      digest: bytesDigestOf(frameBody),
    }],
    sessions: [{
      taskId: T1,
      schema: 'session-capsule/v1',
      body: sessionBody,
      digest: bytesDigestOf(sessionBody),
    }],
    attestations: { coverage: null, receipts: [] },
  };

  const signingInput = Buffer.concat([
    Buffer.from('ctxproof\u0000proof-packet/v1\u0000', 'utf8'),
    canonicalBytes(unsigned),
  ]);
  const sig = crypto.sign(null, signingInput, KP_PACKET.privateKey).toString('base64url');
  const signed = Object.assign({}, unsigned, {
    signature: {
      alg: 'Ed25519',
      keyId: KP_PACKET.keyId,
      publicKey: KP_PACKET.publicKey,
      sig,
    },
  });
  return { signed, unsigned, redactedId };
}

function proofPacketSamples() {
  const { signed, unsigned } = buildProofPacket();
  const valid = [
    v('signed-minimal-subgraph', signed),
    v('unsigned-packet', unsigned),
  ];
  const invalid = [
    bad('packet-version', 'PACKET_VERSION', mutate(signed, (d) => { d.packetVersion = 'proof-packet/v0'; })),
    bad('graph-schema', 'SCHEMA_MISMATCH', mutate(signed, (d) => { d.graphSchema = 'node-graph/v4'; })),
    bad('canonicalization-v2', 'SCHEMA_MISMATCH', mutate(signed, (d) => { d.canonicalization = 'canonicalization/v2'; })),
    bad('graph-root-mismatch', 'PROOF_INVALID', mutate(signed, (d) => { d.graphRoot = h('tampered-root'); })),
    bad('node-unsorted', 'NODE_ORDER', mutate(signed, (d) => {
      const first = d.nodes[0];
      d.nodes[0] = d.nodes[1];
      d.nodes[1] = first;
    })),
    bad('redaction-leak', 'REDACTION_LEAK', mutate(signed, (d) => { d.redactions[0].nodeId = d.nodes[0].id; })),
    bad('payload-digest', 'PAYLOAD_DIGEST', mutate(signed, (d) => { d.frames[0].body.tokens = 999; })),
    bad('bad-signature', 'SIGNATURE_INVALID', mutate(signed, (d) => {
      d.signature.sig = Buffer.alloc(64).toString('base64url');
    })),
    bad('keyid-mismatch', 'BAD_SIGNATURE', mutate(signed, (d) => {
      d.signature.keyId = 'ed25519:0000000000000000';
    })),
    bad('unknown-field', 'UNKNOWN_FIELD', mutate(signed, (d) => { d.complete = true; })),
  ];
  return { valid, invalid };
}

// ============================================================
// 证明包逐字段篡改向量
// ============================================================

function buildTamperVectors() {
  const { signed, unsigned } = buildProofPacket();
  const otherKey = KP_OTHER;
  const tamper = [
    { name: 'packet-version', path: 'packetVersion', op: 'set', value: 'proof-packet/v0', expect: 'PACKET_VERSION' },
    { name: 'graph-schema', path: 'graphSchema', op: 'set', value: 'node-graph/v4', expect: 'SCHEMA_MISMATCH' },
    { name: 'workspace-schema', path: 'workspaceSchema', op: 'set', value: 'workspace-graph/v5', expect: 'SCHEMA_MISMATCH' },
    { name: 'canonicalization', path: 'canonicalization', op: 'set', value: 'canonicalization/v2', expect: 'SCHEMA_MISMATCH' },
    { name: 'graph-root', path: 'graphRoot', op: 'set', value: h('tampered-root'), expect: 'PROOF_INVALID' },
    { name: 'leaf-count', path: 'leafCount', op: 'set', value: 6, expect: 'PROOF_INVALID' },
    { name: 'source-graph-root', path: 'sourceGraphRoot', op: 'set', value: 'not-a-hash', expect: 'BAD_HASH' },
    { name: 'source-leaf-count', path: 'sourceLeafCount', op: 'set', value: -1, expect: 'FIELD_TYPE' },
    { name: 'created-at', path: 'createdAt', op: 'set', value: '2026-12-19 10:45', expect: 'BAD_TIME' },
    { name: 'issuer-actor-missing', path: 'issuer.actorId', op: 'delete', expect: 'BAD_ISSUER' },
    { name: 'scope-asof', path: 'scope.asOf', op: 'set', value: '2026/12/19', expect: 'BAD_SCOPE' },
    { name: 'scope-derived', path: 'scope.includeDerived', op: 'set', value: 'no', expect: 'BAD_SCOPE' },
    { name: 'selection-policy', path: 'selection.policy', op: 'set', value: 'everything/v1', expect: 'BAD_SELECTION' },
    { name: 'selection-roots-empty', path: 'selection.roots', op: 'set', value: [], expect: 'BAD_SELECTION' },
    { name: 'selection-budget', path: 'selection.budget.maxNodes', op: 'set', value: -1, expect: 'BAD_SELECTION' },
    { name: 'node-type', path: 'nodes.0.type', op: 'set', value: 'Unicorn', expect: 'SCHEMA_MISMATCH' },
    { name: 'node-status', path: 'nodes.0.status', op: 'set', value: 'weird', expect: 'SCHEMA_MISMATCH' },
    { name: 'node-strength', path: 'nodes.0.evidenceStrength', op: 'set', value: 'legendary', expect: 'SCHEMA_MISMATCH' },
    { name: 'node-content-hash', path: 'nodes.0.contentHash', op: 'set', value: 'sha256:bad', expect: 'BAD_HASH' },
    { name: 'node-label', path: 'nodes.0.label', op: 'set', value: 123, expect: 'FIELD_TYPE' },
    { name: 'node-id-order', path: 'nodes.0.id', op: 'set', value: 'zzz:last', expect: 'NODE_ORDER' },
    { name: 'node-duplicate-id', path: 'nodes.1.id', op: 'set', value: 'claim:login-timeout', expect: 'DUPLICATE_NODE' },
    { name: 'edge-type', path: 'edges.0.type', op: 'set', value: 'teleports', expect: 'SCHEMA_MISMATCH' },
    { name: 'edge-strength', path: 'edges.0.evidenceStrength', op: 'set', value: 'mythic', expect: 'SCHEMA_MISMATCH' },
    { name: 'edge-span', path: 'edges.0.span', op: 'set', value: 'intergalactic', expect: 'FIELD_TYPE' },
    { name: 'edge-dangling-to', path: 'edges.0.to', op: 'set', value: 'ghost:node', expect: 'EDGE_DANGLING' },
    { name: 'edge-dangling-from', path: 'edges.0.from', op: 'set', value: 'ghost:node', expect: 'EDGE_DANGLING' },
    { name: 'proof-node-duplicate', path: 'proofs.0.nodeId', op: 'set', value: 'decision:504', expect: 'PROOF_MISMATCH' },
    { name: 'proof-artifact-node', path: 'proofs.0.artifact.nodeId', op: 'set', value: 'decision:504', expect: 'PROOF_INVALID' },
    { name: 'proof-artifact-root', path: 'proofs.0.artifact.root', op: 'set', value: h('other-root'), expect: 'PROOF_INVALID' },
    { name: 'proof-artifact-index', path: 'proofs.0.artifact.index', op: 'set', value: 99, expect: 'PROOF_INVALID' },
    { name: 'proof-artifact-leaf-hash', path: 'proofs.0.artifact.leafHash', op: 'set', value: 'sha256:nothex', expect: 'PROOF_INVALID' },
    { name: 'proof-siblings-drop', path: 'proofs.0.artifact.siblings.0', op: 'delete', expect: 'PROOF_INVALID' },
    { name: 'proof-missing', path: 'proofs.0', op: 'delete', expect: 'PROOF_MISSING' },
    { name: 'redaction-node-leak', path: 'redactions.0.nodeId', op: 'set', value: 'claim:login-timeout', expect: 'REDACTION_LEAK' },
    { name: 'redaction-reason', path: 'redactions.0.reason', op: 'set', value: 'because', expect: 'FIELD_TYPE' },
    { name: 'exclusion-kind', path: 'redactions.0.exclusionProof.kind', op: 'set', value: 'inclusion', expect: 'EXCLUSION_INVALID' },
    { name: 'exclusion-root', path: 'redactions.0.exclusionProof.root', op: 'set', value: h('other-root'), expect: 'EXCLUSION_INVALID' },
    { name: 'exclusion-predecessor-drop', path: 'redactions.0.exclusionProof.predecessor', op: 'delete', expect: 'EXCLUSION_INVALID' },
    { name: 'exclusion-proof-drop', path: 'redactions.0.exclusionProof', op: 'delete', expect: 'EXCLUSION_INVALID' },
    { name: 'frame-body', path: 'frames.0.body.tokens', op: 'set', value: 999, expect: 'PAYLOAD_DIGEST' },
    { name: 'frame-digest', path: 'frames.0.digest', op: 'set', value: h('other-digest'), expect: 'PAYLOAD_DIGEST' },
    { name: 'frame-schema', path: 'frames.0.schema', op: 'set', value: 'context-frame/v0', expect: 'SCHEMA_MISMATCH' },
    { name: 'session-body', path: 'sessions.0.body.summary', op: 'set', value: 'tampered', expect: 'PAYLOAD_DIGEST' },
    { name: 'session-task-id', path: 'sessions.0.taskId', op: 'set', value: 'task_bad', expect: 'BAD_ID' },
    { name: 'attestations-coverage', path: 'attestations.coverage', op: 'set', value: 'yes', expect: 'FIELD_TYPE' },
    { name: 'external-ref-id', path: 'externalRefs.0.id', op: 'set', value: 'claim:external-2', expect: 'EDGE_DANGLING' },
    { name: 'signature-alg', path: 'signature.alg', op: 'set', value: 'RSA', expect: 'BAD_SIGNATURE' },
    { name: 'signature-sig', path: 'signature.sig', op: 'set', value: Buffer.alloc(64).toString('base64url'), expect: 'SIGNATURE_INVALID' },
    { name: 'signature-public-key', path: 'signature.publicKey', op: 'set', value: otherKey.publicKey, expect: 'BAD_SIGNATURE' },
    { name: 'signature-key-id', path: 'signature.keyId', op: 'set', value: 'ed25519:0000000000000000', expect: 'BAD_SIGNATURE' },
  ];
  return { base: signed, unsignedDigest: bytesDigestOf(unsigned), tamper };
}

// ============================================================
// 汇总输出
// ============================================================

function main() {
  const contracts = {
    cir: cirSamples(),
    obligation: obligationSamples(),
    'coverage-certificate': coverageCertSamples(),
    'context-frame': contextFrameSamples(),
    'model-profile': modelProfileSamples(),
    'layout-plan': layoutPlanSamples(),
    'task-state': taskStateSamples(),
    'continuity-certificate': continuityCertSamples(),
    'journal-event': journalEventSamples(),
    'memory-op': memoryOpSamples(),
    'merge-plan': mergePlanSamples(),
    'merge-proof': mergeProofSamples(),
    'agent-cap': agentCapSamples(),
    'agent-result': agentResultSamples(),
    actor: actorSamples(),
    'provider-abi': providerAbiSamples(),
    'test-evidence': testEvidenceSamples(),
    'test-select': testSelectSamples(),
    'conflict-node': conflictNodeSamples(),
    'proof-packet': proofPacketSamples(),
    'proof-selection': proofSelectionSamples(),
  };

  const samplesDoc = {
    schema: 'contextpocket-contract-samples/v4',
    note: '4.0 M0 黄金样本（21 份契约）。valid 必须零错误；invalid 必须命中 expect 声明的错误码。由 generate-v4.js 生成，勿手改。',
    generatedBy: 'tests/fixtures/contracts/generate-v4.js',
    contracts,
  };
  fs.writeFileSync(OUT_SAMPLES, JSON.stringify(samplesDoc, null, 2) + '\n', 'utf8');

  const vectors = buildTamperVectors();
  fs.mkdirSync(path.dirname(OUT_VECTORS), { recursive: true });
  fs.writeFileSync(OUT_VECTORS, JSON.stringify(vectors, null, 2) + '\n', 'utf8');

  let validCount = 0;
  let invalidCount = 0;
  for (const key of Object.keys(contracts)) {
    validCount += contracts[key].valid.length;
    invalidCount += contracts[key].invalid.length;
  }
  process.stdout.write('wrote ' + path.relative(process.cwd(), OUT_SAMPLES) + ' (' + validCount + ' valid, ' + invalidCount + ' invalid across ' + Object.keys(contracts).length + ' contracts)\n');
  process.stdout.write('wrote ' + path.relative(process.cwd(), OUT_VECTORS) + ' (' + vectors.tamper.length + ' tamper vectors)\n');
}

main();
