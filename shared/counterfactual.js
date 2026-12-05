'use strict';

/**
 * ContextPocket — Counterfactual Lab（3.7）
 *
 * 回答一个 3.6 回答不了的问题：**如果把记忆改成另一种说法，契约会怎么变？**
 *
 * 做法只有一条：把口袋复制到系统临时目录，在副本上应用声明式 mutation，
 * 用**同一个** compileContract + 同一份 Git 身份重新编译，然后 diff。
 *
 * 为什么是临时副本而不是"内存覆盖"：
 *   契约编译要读 absolute.md / log.md / knowledge.md / decisions.md，
 *   在内存里伪造一份 IR 就等于绕过真值，结论也不再可信。复制副本让它
 *   走完全一样的代码路径 —— 只是落在别处。
 *
 * 硬边界：
 *   - 主记忆一个字节都不写：副本在 os.tmpdir() 下，跑完删除；
 *   - 不写 Git 历史：只读 Git 身份，从不 commit / checkout / stash；
 *   - 产物永远 hypothetical：分支结论不是项目相信的事实；
 *   - mutation 是数据不是代码：只支持追加/替换/删除文本，不执行任何东西。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { createSnapshot, hashSources, digestSources, canonicalJson, sha256 } = require('./memory-snapshot');
const { compileContract } = require('./context-contract');
const { buildNodeGraph, buildHypothesisOverlay } = require('./node-graph');
const graphQuery = require('./graph-query');

const SCENARIO_SCHEMA = 'counterfactual-scenario/v1';
const RESULT_SCHEMA = 'counterfactual-result/v1';
const MUTATION_OPS = ['append-text', 'replace-text', 'remove-text'];

/** 只允许改口袋根目录下的 Markdown：子路径与二进制一律拒绝。 */
function assertPocketMarkdown(file) {
  if (typeof file !== 'string' || !file.trim()) throw new Error('mutation.file is required');
  if (path.basename(file) !== file) throw new Error('mutation.file must be a bare file name: ' + file);
  if (!/\.md$/i.test(file)) throw new Error('mutation.file must be a Markdown file: ' + file);
  return file;
}

/** 读场景：接受对象或 JSON 文件路径。 */
function loadScenario(input) {
  if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  const file = path.resolve(String(input || ''));
  let text;
  try {
    text = fs.readFileSync(file, 'utf-8');
  } catch (e) {
    throw new Error('cannot read scenario file: ' + file);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error('scenario file is not valid JSON: ' + e.message);
  }
}

function validateScenario(scenario) {
  if (!scenario || typeof scenario !== 'object') throw new Error('scenario must be an object');
  if (scenario.schema !== SCENARIO_SCHEMA) throw new Error('scenario.schema must be ' + SCENARIO_SCHEMA);
  if (!Array.isArray(scenario.branches) || scenario.branches.length === 0) {
    throw new Error('scenario.branches must contain at least one branch');
  }
  const ids = new Set();
  for (const branch of scenario.branches) {
    if (!branch || typeof branch !== 'object') throw new Error('every branch must be an object');
    if (typeof branch.id !== 'string' || !branch.id.trim()) throw new Error('every branch needs a non-empty id');
    if (ids.has(branch.id)) throw new Error('duplicate branch id: ' + branch.id);
    ids.add(branch.id);
    const mutations = branch.mutations === undefined ? [] : branch.mutations;
    if (!Array.isArray(mutations)) throw new Error('branch ' + branch.id + ': mutations must be an array');
    mutations.forEach((mutation, index) => {
      if (!mutation || typeof mutation !== 'object') {
        throw new Error('branch ' + branch.id + ' mutation #' + (index + 1) + ' must be an object');
      }
      if (MUTATION_OPS.indexOf(mutation.op) === -1) {
        throw new Error('branch ' + branch.id + ' mutation #' + (index + 1) + ': unsupported op "' + mutation.op + '"');
      }
      assertPocketMarkdown(mutation.file);
      if (mutation.op === 'append-text' && typeof mutation.text !== 'string') {
        throw new Error('branch ' + branch.id + ' mutation #' + (index + 1) + ': append-text needs text');
      }
      if (mutation.op === 'replace-text') {
        if (typeof mutation.before !== 'string' || !mutation.before) {
          throw new Error('branch ' + branch.id + ' mutation #' + (index + 1) + ': replace-text needs before');
        }
        if (typeof mutation.after !== 'string') {
          throw new Error('branch ' + branch.id + ' mutation #' + (index + 1) + ': replace-text needs after');
        }
      }
      if (mutation.op === 'remove-text' && (typeof mutation.before !== 'string' || !mutation.before)) {
        throw new Error('branch ' + branch.id + ' mutation #' + (index + 1) + ': remove-text needs before');
      }
    });
    if (branch.changes !== undefined && !Array.isArray(branch.changes)) {
      throw new Error('branch ' + branch.id + ': changes must be an array of repo-relative paths');
    }
  }
  return scenario;
}

/** 递归删除：不依赖 fs.rmSync（Node 14.0 没有它）。 */
function removeDir(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) removeDir(full);
    else {
      try { fs.unlinkSync(full); } catch (e) { /* best effort */ }
    }
  }
  try { fs.rmdirSync(dir); } catch (e) { /* best effort */ }
}

/** 复制口袋根目录下的 Markdown 到隔离副本（不含 assets 缓存）。 */
function copyPocketMarkdown(pocketDir, targetDir) {
  const entries = fs.readdirSync(pocketDir, { withFileTypes: true });
  const copied = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    fs.copyFileSync(path.join(pocketDir, entry.name), path.join(targetDir, entry.name));
    copied.push(entry.name);
  }
  copied.sort();
  return copied;
}

function applyMutations(dir, branch) {
  const applied = [];
  for (const mutation of branch.mutations || []) {
    const file = path.join(dir, mutation.file);
    let text;
    try {
      text = fs.readFileSync(file, 'utf-8');
    } catch (e) {
      throw new Error('branch ' + branch.id + ': mutation target does not exist: ' + mutation.file);
    }
    if (mutation.op === 'append-text') {
      fs.writeFileSync(file, text + mutation.text, 'utf-8');
    } else {
      const occurrences = text.split(mutation.before).length - 1;
      if (occurrences !== 1) {
        throw new Error('branch ' + branch.id + ': ' + mutation.op + ' expected exactly one match in ' +
          mutation.file + ', found ' + occurrences);
      }
      const next = mutation.op === 'replace-text'
        ? text.replace(mutation.before, mutation.after)
        : text.replace(mutation.before, '');
      fs.writeFileSync(file, next, 'utf-8');
    }
    applied.push({ op: mutation.op, file: mutation.file });
  }
  return applied;
}

/** 判定变化的原因解释：每个新增/消失的原因码都指回具体条目。 */
function explainVerdictChange(base, branch) {
  const before = new Set(base.reasonCodes || []);
  const after = new Set(branch.reasonCodes || []);
  const itemsFor = (contract, code) => {
    const out = [];
    for (const item of contract.hardConstraints || []) {
      if (item.reasonCode !== code) continue;
      out.push({ claimId: item.claimId, kind: item.kind, text: item.text, source: item.source });
    }
    for (const item of contract.openQuestions || []) {
      if (item.reasonCode !== code) continue;
      out.push({ claimId: item.claimId, kind: item.kind, text: item.text, source: item.source });
    }
    return out.sort((a, b) => String(a.claimId).localeCompare(String(b.claimId)));
  };
  const added = [...after].filter((code) => !before.has(code)).sort();
  const removed = [...before].filter((code) => !after.has(code)).sort();
  return {
    transition: (base.verdict || '?') + '→' + (branch.verdict || '?'),
    verdictChanged: (base.verdict || null) !== (branch.verdict || null),
    added: added.map((code) => ({ code, items: itemsFor(branch, code) })),
    removed: removed.map((code) => ({ code, items: itemsFor(base, code) })),
  };
}

function constraintIds(contract) {
  const ids = new Set();
  for (const item of contract.hardConstraints || []) ids.add(item.claimId);
  for (const item of contract.openQuestions || []) ids.add(item.claimId);
  return [...ids].sort();
}

/**
 * 跑一次反事实实验。
 *
 * @param {string} pocketDir
 * @param {object|string} scenarioInput 场景对象或 JSON 文件路径
 * @param {object} [options]
 * @param {string} [options.task] 覆盖 scenario.task
 * @param {object} [options.snapshot] 复用调用方的快照（主记忆的唯一一次采集）
 * @param {number} [options.depth] 影响半径深度
 * @returns {object} 结果（全部标记 hypothetical）
 */
function runCounterfactual(pocketDir, scenarioInput, options = {}) {
  const scenario = validateScenario(loadScenario(scenarioInput));
  const task = String(options.task || scenario.task || '').trim();
  if (!task) throw new Error('a task is required: set scenario.task or pass options.task');

  const snapshot = options.snapshot || createSnapshot(pocketDir);
  const projectDir = snapshot.projectDir || options.projectDir;
  const baseGraph = options.graph || snapshot.nodeGraph || buildNodeGraph(pocketDir, { snapshot });

  // 隔离证据：跑之前与跑之后，主记忆的摘要必须一模一样。
  const beforeDigest = digestSources(hashSources(pocketDir));

  const baseContract = compileContract(pocketDir, task, {
    snapshot,
    projectDir,
    quality: options.quality,
    backgroundProvider: options.backgroundProvider,
  });

  const branches = [];
  const tempDirs = [];
  try {
    for (const branch of scenario.branches) {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-counterfactual-'));
      tempDirs.push(tempDir);
      copyPocketMarkdown(pocketDir, tempDir);
      const applied = applyMutations(tempDir, branch);

      const branchSnapshot = createSnapshot(tempDir, { projectDir });
      const branchContract = compileContract(tempDir, task, {
        snapshot: branchSnapshot,
        projectDir,
        quality: options.quality,
        backgroundProvider: options.backgroundProvider,
      });

      const impact = [];
      for (const rel of branch.changes || []) {
        const target = String(rel).indexOf('file:') === 0 ? String(rel) : 'file:' + String(rel);
        impact.push(graphQuery.impactReport(pocketDir, target, {
          snapshot,
          graph: baseGraph,
          depth: options.depth,
          maxNodes: options.maxNodes,
          maxVisited: options.maxVisited,
        }));
      }

      branches.push({
        id: branch.id,
        label: branch.label || branch.id,
        note: branch.note || null,
        hypothetical: true,
        mutations: applied,
        changes: (branch.changes || []).slice(),
        verdict: branchContract.verdict,
        reasonCodes: branchContract.reasonCodes,
        transition: (baseContract.verdict || '?') + '→' + (branchContract.verdict || '?'),
        verdictChanged: baseContract.verdict !== branchContract.verdict,
        why: explainVerdictChange(baseContract, branchContract),
        constraintIds: constraintIds(branchContract),
        diff: graphQuery.diffContract(baseContract, branchContract),
        impact,
        branchSnapshotId: branchSnapshot.snapshotId,
      });
    }
  } finally {
    for (const dir of tempDirs) removeDir(dir);
  }

  const afterDigest = digestSources(hashSources(pocketDir));

  const result = {
    schema: RESULT_SCHEMA,
    hypothetical: true,
    task,
    snapshotId: snapshot.snapshotId,
    isolation: {
      // 这两行是可审计的断言，不是口号：跑完再算一次摘要。
      mainPocketUnchanged: beforeDigest === afterDigest,
      memoryDigest: afterDigest,
      writesGit: false,
      tempBranches: branches.length,
    },
    base: {
      verdict: baseContract.verdict,
      reasonCodes: baseContract.reasonCodes,
      constraintIds: constraintIds(baseContract),
    },
    branches,
  };
  result.graph = buildHypothesisOverlay(baseGraph, result);
  result.resultDigest = sha256(canonicalJson({
    task: result.task,
    base: result.base,
    branches: branches.map((branch) => ({
      id: branch.id,
      verdict: branch.verdict,
      reasonCodes: branch.reasonCodes,
      mutations: branch.mutations,
    })),
  }));
  return result;
}

module.exports = {
  SCENARIO_SCHEMA,
  RESULT_SCHEMA,
  MUTATION_OPS,
  loadScenario,
  validateScenario,
  runCounterfactual,
  explainVerdictChange,
};
