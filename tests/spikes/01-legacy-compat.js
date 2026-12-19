'use strict';

/**
 * M0 spike ①：旧解析器对 CP-FRAME / CP-AGENT / CP-TASK 追加元数据行与 inbox/ 的兼容性。
 *
 * 判定标准（PLAN §9.3 格式升级否决条件）：
 *   - 旧解析器不因追加行报错，块内容与基线逐字段一致；
 *   - verify 结果与基线一致（不把 inbox/ 当必需文件或格式错误）；
 *   - memoryDigest / snapshotId 不包含 inbox/、profiles/、.contextpocket/；
 *   - 旧 recall 输出不变；verify-format 仍通过。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const writer = require(path.join(ROOT, 'shared', 'writer'));
const { parseLogText } = require(path.join(ROOT, 'shared', 'parser'));
const { verify } = require(path.join(ROOT, 'shared', 'validator'));
const { snapshotIdentity } = require(path.join(ROOT, 'shared', 'memory-snapshot'));
const { recall } = require(path.join(ROOT, 'shared', 'query'));

function mkdtemp(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cp-spike01-' + tag + '-'));
}

function run() {
  const projectDir = mkdtemp('proj');
  const home = mkdtemp('home');
  const env = Object.assign({}, process.env, { CONTEXTPOCKET_HOME: home });
  const oldHome = process.env.CONTEXTPOCKET_HOME;
  process.env.CONTEXTPOCKET_HOME = home;
  try {
    fs.writeFileSync(path.join(projectDir, 'app.js'), '// fixture\n', 'utf8');
    const boot = bootstrap(projectDir, {});
    const pocketDir = boot.pocketDir;

    writer.appendLogBlock(pocketDir, {
      gist: 'legacy parser compatibility baseline',
      user: '先做基线',
      action: '修改 app.js — 基线',
      decisions: ['保持零依赖'],
      tags: ['测试'],
    });

    const logPath = path.join(pocketDir, 'log.md');
    const logBefore = fs.readFileSync(logPath, 'utf8');
    assert.ok(/^--- CP-EVENT:/m.test(logBefore), 'baseline block must carry CP-EVENT');

    const blocksBefore = parseLogText(logBefore).blocks;
    const verifyBefore = verify(pocketDir);
    const snapBefore = snapshotIdentity(pocketDir, { projectDir });
    const recallBefore = recall(pocketDir, 'T1');

    // 可选协作层：inbox / profiles / .contextpocket/cache（不进快照哈希）
    const inboxDir = path.join(pocketDir, 'inbox', 'agents');
    fs.mkdirSync(inboxDir, { recursive: true });
    fs.writeFileSync(path.join(inboxDir, 'ag_0123456789ab.md'), JSON.stringify({
      schema: 'journal-event/v1',
      writerId: 'ag_0123456789ab',
      seq: 1,
      op: { kind: 'append', target: 'claim:not-visible', value: 'UNMERGED_CANARY' },
    }) + '\n', 'utf8');
    fs.mkdirSync(path.join(pocketDir, 'inbox', 'imports'), { recursive: true });
    fs.writeFileSync(path.join(pocketDir, 'inbox', 'imports', 'packet.json'), '{"untrusted":true}\n', 'utf8');
    fs.mkdirSync(path.join(pocketDir, 'profiles'), { recursive: true });
    fs.writeFileSync(path.join(pocketDir, 'profiles', 'default.json'), '{"id":"default"}\n', 'utf8');
    fs.mkdirSync(path.join(pocketDir, '.contextpocket', 'cache'), { recursive: true });
    fs.writeFileSync(path.join(pocketDir, '.contextpocket', 'cache', 'derived.json'), '{"cache":true}\n', 'utf8');

    const snapOptional = snapshotIdentity(pocketDir, { projectDir });
    assert.strictEqual(snapOptional.memoryDigest, snapBefore.memoryDigest, 'memoryDigest must exclude inbox/profiles/cache');
    assert.strictEqual(snapOptional.snapshotId, snapBefore.snapshotId, 'snapshotId must exclude optional layers');
    assert.deepStrictEqual(snapOptional.sources, snapBefore.sources, 'sources must stay top-level Markdown only');
    assert.ok(snapOptional.sources.every((source) => source.path.indexOf('/') === -1),
      'sources must not include inbox/ files');

    // 追加元数据行：位于 CP-EVENT 之后、正文之前（PLAN §9.2 的规范位置）。
    // 它们属于 log.md 真相内容，会改变 log.md 哈希；但旧解析器的结果必须不变。
    const metadata = [
      '--- CP-FRAME: frame_0123456789abcdef01234567 ---',
      '--- CP-AGENT: ag_0123456789ab ---',
      '--- CP-TASK: task_0123456789ab ---',
    ].join('\n') + '\n';
    const logAfter = logBefore.replace(/(^--- CP-EVENT:.*---\n)/m, '$1' + metadata);
    assert.notStrictEqual(logAfter, logBefore, 'metadata lines must be inserted');
    fs.writeFileSync(logPath, logAfter, 'utf8');

    const blocksAfter = parseLogText(logAfter).blocks;
    assert.deepStrictEqual(blocksAfter, blocksBefore, 'old parser must ignore appended metadata lines');

    const verifyAfter = verify(pocketDir);
    assert.strictEqual(verifyAfter.errorCount, verifyBefore.errorCount, 'verify error count changed');
    assert.strictEqual(verifyAfter.warningCount, verifyBefore.warningCount, 'verify warning count changed');
    assert.strictEqual(verifyAfter.results.length, verifyBefore.results.length, 'verify result count changed');

    const snapAfter = snapshotIdentity(pocketDir, { projectDir });
    assert.strictEqual(snapAfter.sources.length, snapBefore.sources.length, 'no new source files may appear');
    assert.notStrictEqual(snapAfter.memoryDigest, snapBefore.memoryDigest,
      'metadata lines live in log.md, so the truth hash is expected to change');

    const recallAfter = recall(pocketDir, 'T1');
    assert.deepStrictEqual(recallAfter, recallBefore, 'old recall output must not change');

    // 旧 verify-format 也应忽略追加行（M0 不要求它校验新行格式）。
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-format.js'), '--dir', pocketDir], {
      cwd: ROOT, env, encoding: 'utf8', stdio: 'pipe',
    });

    return {
      name: '01-legacy-compat',
      ok: true,
      checks: {
        parserIgnoresMetadata: true,
        verifyStable: { errors: verifyAfter.errorCount, warnings: verifyAfter.warningCount, results: verifyAfter.results.length },
        snapshotStableForOptionalLayers: { memoryDigest: snapOptional.memoryDigest, snapshotId: snapOptional.snapshotId, sources: snapOptional.sources.length },
        logHashChangesWithMetadata: true,
        recallStable: true,
        verifyFormatPassed: true,
        inboxExcludedFromSnapshot: true,
      },
    };
  } finally {
    if (oldHome === undefined) delete process.env.CONTEXTPOCKET_HOME;
    else process.env.CONTEXTPOCKET_HOME = oldHome;
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
}

module.exports = { run };

if (require.main === module) {
  console.log(JSON.stringify(run(), null, 2));
}
