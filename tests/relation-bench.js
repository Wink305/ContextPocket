'use strict';

/**
 * RelationBench（3.9 P0，确定性变异夹具，进主套件）
 *
 * 用直接 API 跑一条跨两个口袋的关系生命周期，把“关系可信”拆成可复算的指标：
 *   关系精度   弱证据（lexical）永远停在 proposed，确认被 BASIS_TOO_WEAK 拒绝；
 *   漂移       事件正文变一个字符，snapshot 关系立刻 stale；
 *   路径改名   文件从 src/a.ts 改名到 src/b.ts，existence 关系 stale ENDPOINT_MISSING；
 *   撤回       已确认关系撤回后 RETRACTED_TERMINAL，不能再确认；
 *   禁止自动重绑 stale 只能经显式 rebind 生成 supersedes 新关系（旧关系 retracted）；
 *   信任域隔离 每条关系的稳定端点带各自口袋的 trustDomain，跨口袋不会混成同一域。
 *
 * 全部确定性，不调用模型；任何一条门禁退化都会直接在这里失败。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { assert, test } = require('./harness');

const ROOT = path.join(__dirname, '..');
const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const workspace = require(path.join(ROOT, 'lang', 'lib', 'workspace'));
const relations = require(path.join(ROOT, 'lang', 'lib', 'workspace-relations'));

function makePocket(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const x = 1;\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'src', 'app.js'), '// fixture\n', 'utf8');
  const result = bootstrap(dir, {});
  const log = [
    '# ContextPocket · LOG',
    '',
    '--- SESSION: 2026-11-01 ---',
    '',
    '## T1 · 初版 · [架构]',
    '--- WHEN: 2026-11-01 ---',
    '',
    '### User',
    '- 原话：建立 ' + name + ' 的基线',
    '',
    '### Action',
    '- 新增 src/app.js — 初版',
    '',
    '## T2 · 文件 · [架构]',
    '--- WHEN: 2026-11-02 ---',
    '',
    '### User',
    '- 原话：登记文件节点',
    '',
    '### Action',
    '- 新增 src/a.ts — 初版',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(result.pocketDir, 'log.md'), log, 'utf8');
  return { dir: dir, pocketDir: result.pocketDir };
}

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-relbench-'));
  const api = makePocket(root, 'api');
  const web = makePocket(root, 'web');
  workspace.initWorkspace(root, { name: 'relbench' });
  workspace.addPocket(root, 'api', api.dir);
  workspace.addPocket(root, 'web', web.dir);
  return {
    root: root,
    api: api,
    web: web,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function catchCode(run) {
  try {
    run();
  } catch (error) {
    return error.code || null;
  }
  return null;
}

function entryOf(ledger, id) {
  return ledger.entries.find((entry) => entry.id === id) || null;
}

test('relation-bench: golden lifecycle enforces precision, drift, rename, retract and stale gates', () => {
  const fixture = setup();
  try {
    const root = fixture.root;
    const r1 = relations.addRelation(root, {
      from: 'api:event:T1', to: 'web:event:T1', type: 'affects',
    }, { apply: true, approve: true });
    const r2 = relations.addRelation(root, {
      from: 'api:event:T1', to: 'web:event:T1', type: 'depends-on', basis: 'lexical',
    }, { apply: true, approve: true });
    const r3 = relations.addRelation(root, {
      from: 'api:file:src/a.ts', to: 'web:file:src/app.js', type: 'documents',
    }, { apply: true, approve: true });
    const r4 = relations.addRelation(root, {
      from: 'api:event:T1', to: 'web:event:T1', type: 'documents',
    }, { apply: true, approve: true });
    assert.deepStrictEqual(
      [r1.relation.id, r2.relation.id, r3.relation.id, r4.relation.id],
      ['REL-1', 'REL-2', 'REL-3', 'REL-4']
    );
    assert.strictEqual(r1.relation.doc.status, 'confirmed');
    assert.strictEqual(r2.relation.doc.status, 'proposed');
    assert.strictEqual(r3.relation.doc.status, 'confirmed');
    assert.strictEqual(r4.relation.doc.status, 'confirmed');

    // 关系精度：弱证据不能被确认。
    assert.strictEqual(
      catchCode(() => relations.confirmRelation(root, 'REL-2', {}, { apply: true, approve: true })),
      'BASIS_TOO_WEAK',
      'lexical 关系不得越过确认门禁'
    );
    let ledger = relations.ledgerRelations(root, { apply: true }).ledger;
    assert.strictEqual(ledger.entries.length, 4);
    assert.strictEqual(ledger.entries.filter((entry) => entry.status === 'confirmed').length, 3);
    assert.strictEqual(entryOf(ledger, 'REL-2').status, 'proposed');

    // 撤回：已确认关系撤回后为终态，重复确认必须被拒。
    relations.retractRelation(root, 'REL-4', {}, { apply: true, approve: true });
    assert.strictEqual(
      catchCode(() => relations.confirmRelation(root, 'REL-4', {}, { apply: true, approve: true })),
      'RETRACTED_TERMINAL',
      '撤回后的关系不得再确认'
    );

    // 漂移：事件正文变一个字符，snapshot 关系立刻 stale，禁止自动回到 confirmed。
    const webLog = path.join(fixture.web.pocketDir, 'log.md');
    fs.writeFileSync(
      webLog,
      fs.readFileSync(webLog, 'utf8').replace('- 新增 src/app.js — 初版', '- 新增 src/app.js — 已修订'),
      'utf8'
    );
    ledger = relations.ledgerRelations(root, { apply: true }).ledger;
    assert.strictEqual(entryOf(ledger, 'REL-1').status, 'stale');
    assert.strictEqual(entryOf(ledger, 'REL-1').staleReason, 'SNAPSHOT_CHANGED');
    assert.strictEqual(
      catchCode(() => relations.confirmRelation(root, 'REL-1', {}, { apply: true, approve: true })),
      'STALE_REQUIRES_REBIND',
      'stale 关系只能显式重绑'
    );
    ledger = relations.ledgerRelations(root, { apply: true }).ledger;
    assert.strictEqual(ledger.entries.length, 4, 'stale 不得触发自动重绑');
    assert.strictEqual(entryOf(ledger, 'REL-1').status, 'stale');

    // 显式重绑：生成 supersedes 新关系，旧关系 retracted。
    const rebind1 = relations.rebindRelation(root, 'REL-1', {
      from: 'api:event:T1', to: 'web:event:T1',
    }, { apply: true, approve: true });
    assert.strictEqual(rebind1.relation.id, 'REL-5');
    assert.strictEqual(rebind1.relation.doc.status, 'confirmed');
    assert.strictEqual(rebind1.relation.doc.supersedes, 'REL-1');
    ledger = relations.ledgerRelations(root, { apply: true }).ledger;
    assert.strictEqual(entryOf(ledger, 'REL-1').status, 'retracted');
    assert.strictEqual(entryOf(ledger, 'REL-5').status, 'confirmed');
    assert.strictEqual(entryOf(ledger, 'REL-5').supersedes, 'REL-1');

    // 路径改名：文件 a.ts → b.ts，existence 关系 stale ENDPOINT_MISSING；显式重绑到新路径。
    fs.renameSync(
      path.join(fixture.api.dir, 'src', 'a.ts'),
      path.join(fixture.api.dir, 'src', 'b.ts')
    );
    const apiLog = path.join(fixture.api.pocketDir, 'log.md');
    fs.writeFileSync(
      apiLog,
      fs.readFileSync(apiLog, 'utf8').replace('- 新增 src/a.ts — 初版', '- 新增 src/b.ts — 初版'),
      'utf8'
    );
    ledger = relations.ledgerRelations(root, { apply: true }).ledger;
    assert.strictEqual(entryOf(ledger, 'REL-3').status, 'stale');
    assert.strictEqual(entryOf(ledger, 'REL-3').staleReason, 'ENDPOINT_MISSING');
    assert.strictEqual(
      catchCode(() => relations.confirmRelation(root, 'REL-3', {}, { apply: true, approve: true })),
      'STALE_REQUIRES_REBIND'
    );
    const rebind3 = relations.rebindRelation(root, 'REL-3', {
      from: 'api:file:src/b.ts', to: 'web:file:src/app.js',
    }, { apply: true, approve: true });
    assert.strictEqual(rebind3.relation.id, 'REL-6');
    assert.strictEqual(rebind3.relation.doc.supersedes, 'REL-3');
    const finalSummary = relations.ledgerRelations(root, { apply: true });
    const finalLedger = finalSummary.ledger;
    assert.strictEqual(entryOf(finalLedger, 'REL-3').status, 'retracted');
    assert.strictEqual(entryOf(finalLedger, 'REL-6').status, 'confirmed');
    assert.deepStrictEqual(finalLedger.entries.map((entry) => entry.status), [
      'retracted', 'proposed', 'retracted', 'retracted', 'confirmed', 'confirmed',
    ]);
    assert.deepStrictEqual(relations.verifyRelations(root).issues, []);
    assert.strictEqual(finalSummary.verification.ok, true);
  } finally {
    fixture.cleanup();
  }
});

test('relation-bench: ledger rebuild is deterministic and isolates trust domains', () => {
  const fixture = setup();
  try {
    const root = fixture.root;
    relations.addRelation(root, {
      from: 'api:event:T1', to: 'web:event:T1', type: 'affects',
    }, { apply: true, approve: true });
    relations.addRelation(root, {
      from: 'api:event:T1', to: 'web:event:T1', type: 'depends-on', basis: 'lexical',
    }, { apply: true, approve: true });

    const first = relations.ledgerRelations(root, { apply: true }).ledger;
    const second = relations.ledgerRelations(root, { apply: true }).ledger;
    assert.strictEqual(first.ledgerVersion, second.ledgerVersion, '同一输入重算必须得到同一 ledgerVersion');
    assert.strictEqual(first.sourceDigest, second.sourceDigest);
    assert.strictEqual(first.entries.length, 2);
    assert.deepStrictEqual(first.warnings, []);

    const confirmed = first.entries.filter((entry) => entry.status === 'confirmed');
    const proposed = first.entries.filter((entry) => entry.status === 'proposed');
    assert.strictEqual(confirmed.length, 1);
    assert.strictEqual(proposed.length, 1);
    assert.strictEqual(proposed[0].evidenceStrength, 'weak');
    assert.strictEqual(confirmed[0].evidenceStrength, 'strong');

    // 信任域隔离：跨口袋关系的两端各属自己的口袋信任域，不能相等或为空。
    for (const entry of first.entries) {
      const fromDomain = entry.stableEndpoints.from.trustDomain;
      const toDomain = entry.stableEndpoints.to.trustDomain;
      assert.ok(/^td:/.test(fromDomain), 'from 端点必须带口袋信任域');
      assert.ok(/^td:/.test(toDomain), 'to 端点必须带口袋信任域');
      assert.notStrictEqual(fromDomain, toDomain, '跨口袋关系两端不得属于同一信任域');
      assert.strictEqual(entry.stableEndpoints.from.workspace, entry.stableEndpoints.to.workspace);
      assert.notStrictEqual(entry.stableEndpoints.from.pocket, entry.stableEndpoints.to.pocket);
    }
  } finally {
    fixture.cleanup();
  }
});