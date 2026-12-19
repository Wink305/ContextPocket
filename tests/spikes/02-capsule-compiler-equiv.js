'use strict';

/**
 * M0 spike ②：capsule 后端走「编译器 → 帧/中间对象 → 序列化」与现行 buildCapsule 逐字节等价原型。
 *
 * 诚实边界：M0 不实现 M1 的完整 Context Compiler；本原型只验证最关键的兼容前提 ——
 * 把 buildCapsule 的产物无损拆成规范化中间对象再重组，字节与校验结果完全一致，
 * 且对多组任务/预算成立。M1 的编译器只要产出同一中间对象，切换后端就不会改变默认字节。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = path.join(__dirname, '..', '..');
const { bootstrap } = require(path.join(ROOT, 'lib', 'bootstrap'));
const writer = require(path.join(ROOT, 'shared', 'writer'));
const capsuleMod = require(path.join(ROOT, 'shared', 'context-capsule'));
const { createSnapshot } = require(path.join(ROOT, 'shared', 'memory-snapshot'));

// 与 buildCapsule 的返回键顺序一致，才能做字节级比较。
const CAPSULE_KEYS = ['schema', 'snapshot', 'query', 'budget',
  'hardConstraints', 'directEvidence', 'decisions', 'testsAndFiles', 'conflicts', 'gaps', 'omissions',
  'complete', 'planCounters'];

function frameFromCapsule(capsule) {
  return {
    schema: 'cir-compile-frame/v1',
    snapshot: capsule.snapshot,
    query: capsule.query,
    budget: capsule.budget,
    complete: capsule.complete,
    planCounters: capsule.planCounters,
    blocks: {
      hardConstraints: capsule.hardConstraints,
      directEvidence: capsule.directEvidence,
      decisions: capsule.decisions,
      testsAndFiles: capsule.testsAndFiles,
      conflicts: capsule.conflicts,
      gaps: capsule.gaps,
      omissions: capsule.omissions,
    },
  };
}

function capsuleFromFrame(frame) {
  assert.strictEqual(frame.schema, 'cir-compile-frame/v1');
  const out = {};
  for (const key of CAPSULE_KEYS) {
    if (key === 'schema') out.schema = capsuleMod.CAPSULE_SCHEMA;
    else if (key in frame) out[key] = frame[key];
    else out[key] = frame.blocks[key];
  }
  return out;
}

function addRedLine(pocketDir) {
  const file = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
  fs.writeFileSync(file, base + '\n\n## 🔒 T1 · 零依赖\n> 不得引入运行时依赖，只用 Node 内置模块\n', 'utf8');
}

function run() {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-spike02-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-spike02-home-'));
  const oldHome = process.env.CONTEXTPOCKET_HOME;
  process.env.CONTEXTPOCKET_HOME = home;
  try {
    fs.writeFileSync(path.join(projectDir, 'app.js'), '// fixture\n', 'utf8');
    const boot = bootstrap(projectDir, {});
    const pocketDir = boot.pocketDir;
    addRedLine(pocketDir);
    writer.appendLogBlock(pocketDir, {
      gist: 'capsule compiler equivalence baseline',
      user: '验证 capsule 后端字节等价',
      action: '修改 app.js — 建立基线',
      decisions: ['统一到 context-compiler'],
      attachments: ['test/app.js'],
      tags: ['架构'],
    });

    const snapshot = createSnapshot(pocketDir, { projectDir });
    const cases = [
      { task: 'capsule 等价性', options: { maxBytes: 65536, maxTokens: 16000 } },
      { task: 'app.js 修改', options: { maxBytes: 2048, maxTokens: 512 } },
    ];
    const results = [];
    for (const item of cases) {
      const capsule = capsuleMod.buildCapsule(pocketDir, item.task, Object.assign({
        projectDir, snapshot,
      }, item.options));
      assert.deepStrictEqual(capsuleMod.validateCapsule(capsule), [], 'buildCapsule output must validate');

      const viaFrame = capsuleFromFrame(frameFromCapsule(capsule));
      assert.deepStrictEqual(capsuleMod.validateCapsule(viaFrame), [], 'reconstructed capsule must validate');
      const bytesA = Buffer.from(JSON.stringify(capsule, null, 2) + '\n', 'utf8');
      const bytesB = Buffer.from(JSON.stringify(viaFrame, null, 2) + '\n', 'utf8');
      assert.ok(bytesA.equals(bytesB), 'frame round-trip must be byte-identical');
      results.push({
        task: item.task,
        bytes: bytesA.length,
        sha256: require('crypto').createHash('sha256').update(bytesA).digest('hex'),
        equal: true,
      });
    }
    return {
      name: '02-capsule-compiler-equiv',
      ok: true,
      scope: 'serialization-level round-trip prototype; full Context Compiler wiring is M1',
      cases: results,
    };
  } finally {
    if (oldHome === undefined) delete process.env.CONTEXTPOCKET_HOME;
    else process.env.CONTEXTPOCKET_HOME = oldHome;
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
}

module.exports = { run, frameFromCapsule, capsuleFromFrame };

if (require.main === module) {
  console.log(JSON.stringify(run(), null, 2));
}
