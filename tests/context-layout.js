'use strict';

/**
 * ContextPocket 4.0 M1 — model-profile/v1 与 layout-plan/v1 测试。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { assert, test, ROOT } = require('./harness');

const profileMod = require(path.join(ROOT, 'shared', 'model-profile'));
const layoutMod = require(path.join(ROOT, 'shared', 'context-layout'));
const contracts = require('./contracts-40');

const OBS = ['ob_' + '1'.repeat(16), 'ob_' + '2'.repeat(16), 'ob_' + '3'.repeat(16)];

function makePages() {
  return [
    { slot: 'pinned_head', tokens: 100, contentRef: 'sha256:' + 'a'.repeat(64), obligationIds: [OBS[0]], sources: ['ContextPocket/absolute.md#T1'] },
    { slot: 'evidence_body', tokens: 200, contentRef: 'sha256:' + 'b'.repeat(64), obligationIds: [OBS[1]], sources: ['ContextPocket/log.md#T1'] },
    { slot: 'gaps_omissions', tokens: 30, contentRef: 'sha256:' + 'c'.repeat(64), obligationIds: [OBS[2]], sources: [] },
    { slot: 'pinned_tail', tokens: 50, contentRef: 'sha256:' + 'd'.repeat(64), obligationIds: [OBS[0]], sources: ['ContextPocket/absolute.md#T1'] },
    { slot: 'footer', tokens: 10, contentRef: 'sha256:' + 'e'.repeat(64), obligationIds: [], sources: [] },
  ];
}

test('layout: plan is deterministic, contract-valid, and order-independent', () => {
  const profile = profileMod.loadProfile('default');
  const pages = makePages();
  const a = layoutMod.buildLayoutPlan({ pages, obligations: OBS, profile });
  const b = layoutMod.buildLayoutPlan({ pages: pages.slice().reverse(), obligations: OBS.slice().reverse(), profile });
  assert.strictEqual(a.refused, false, JSON.stringify(a));
  assert.strictEqual(a.plan.planId, b.plan.planId, 'layout must not depend on input page order');
  assert.strictEqual(JSON.stringify(a.plan), JSON.stringify(b.plan));
  assert.deepStrictEqual(contracts.validateLayoutPlan(a.plan), [], 'layout must satisfy layout-plan/v1');
  assert.strictEqual(a.plan.segments[0].slot, 'pinned_head');
  assert.ok(a.plan.segments.some((seg) => seg.slot === 'pinned_head'));
  assert.strictEqual(a.plan.budget.used, 390);
  assert.ok(a.plan.prefix.breakpoints.indexOf('bp:after-pinned_head') !== -1);
  assert.ok(a.plan.prefix.breakpoints.indexOf('bp:after-pinned_tail') !== -1);
  assert.deepStrictEqual(a.plan.obligations, OBS.slice().sort());
});

test('layout: pinned hard constraints over budget are refused, never truncated', () => {
  const profile = profileMod.loadProfile('default');
  const pages = makePages();
  const refused = layoutMod.buildLayoutPlan({ pages, obligations: OBS, profile, budget: { total: 80, reservedOutput: 20 } });
  assert.strictEqual(refused.refused, true);
  assert.strictEqual(refused.code, 'PINNED_OVER_BUDGET');
  assert.strictEqual(refused.plan, undefined);
});

test('layout: obligation set mismatch is refused rather than silently changed', () => {
  const profile = profileMod.loadProfile('default');
  const refused = layoutMod.buildLayoutPlan({ pages: makePages(), obligations: OBS.concat(['ob_' + '4'.repeat(16)]), profile });
  assert.strictEqual(refused.refused, true);
  assert.strictEqual(refused.code, 'OBLIGATION_MISMATCH');
});

test('layout: cache mode none yields zero estimated hit tokens and bookend stays off by default', () => {
  const profile = profileMod.loadProfile('default');
  assert.strictEqual(profile.layout.bookend, false);
  const a = layoutMod.buildLayoutPlan({ pages: makePages(), obligations: OBS, profile });
  const off = JSON.parse(JSON.stringify(profile));
  off.id = 'no-cache';
  off.cache.mode = 'none';
  const b = layoutMod.buildLayoutPlan({ pages: makePages(), obligations: OBS, profile: off });
  assert.ok(a.plan.metrics.estCacheHitTokens > 0);
  assert.strictEqual(b.plan.metrics.estCacheHitTokens, 0);
  assert.notStrictEqual(a.plan.planId, b.plan.planId);
  assert.ok(a.plan.segments.every((seg) => seg.slot !== 'bookend'));
});

test('profile: invalid profiles are rejected with PROFILE_INVALID', () => {
  const base = profileMod.loadProfile('default');
  const cases = [
    Object.assign({}, base, { unknownField: true }),
    Object.assign({}, base, { effectiveTokens: base.contextTokens + 1 }),
    Object.assign({}, base, { effectiveTokens: Math.floor(base.contextTokens * base.safetyRatio / 1000) + 1 }),
    Object.assign({}, base, { cache: Object.assign({}, base.cache, { mode: 'weird' }) }),
    Object.assign({}, base, { layout: Object.assign({}, base.layout, { tailRepeatMaxRatioPermille: 151 }) }),
    Object.assign({}, base, { layout: Object.assign({}, base.layout, { maxRepeat: 3 }) }),
  ];
  for (const doc of cases) {
    const errors = profileMod.validateProfile(doc);
    assert.ok(errors.length > 0, 'invalid profile must produce errors');
  }
  assert.throws(() => profileMod.loadProfile('/no/such/profile.json'), (e) => e && e.code === 'PROFILE_INVALID');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cp-profile-')), 'p.json');
  fs.writeFileSync(file, JSON.stringify(base), 'utf8');
  const loaded = profileMod.loadProfile(file);
  assert.strictEqual(loaded.id, base.id);
  assert.strictEqual(profileMod.profileDigest(loaded), profileMod.profileDigest(base));
});
