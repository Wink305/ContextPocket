'use strict';

/**
 * ContextPocket — preflight（3.6）
 *
 * 开工前的一次性门禁：同一份快照上同时得到工作树、质量与契约。
 *
 * 为什么必须共用一次采集：如果 workingTree 由 A 查、quality 由 B 查、
 * contract 由 C 查，三个结论描述的就不是同一个时刻 —— 那正是 3.5 的缺口。
 * 这里只建一次快照，其余全部注入。
 */

const fs = require('fs');
const path = require('path');
const { createSnapshot } = require('./memory-snapshot');
const { checkMemoryQuality } = require('./memory-quality');
const { buildContract } = require('./context-pack');
const taskState = require('./task-state');
const sessionKernel = require('./session-kernel');

const PREFLIGHT_SCHEMA = 'context-preflight/v1';

/**
 * @param {string} pocketDir
 * @param {string} [task] 可选任务描述；省略时只做"能不能开工"的全局判定
 * @param {object} [options] 透传给 compileContract（maxChars / hardBudgetRatio / projectDir）
 */
function buildPreflight(pocketDir, task, options = {}) {
  const query = typeof task === 'string' && task.trim() ? task.trim() : 'preflight';
  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir: options.projectDir });
  const quality = checkMemoryQuality(pocketDir, { snapshot });

  const contract = buildContract(pocketDir, query, Object.assign({}, options, {
    snapshot,
    qualityReport: quality,
    // 没有真实任务时不做背景检索：拿 "preflight" 去搜记忆只会召回噪声。
    backgroundProvider: options.backgroundProvider === undefined
      ? (typeof task === 'string' && task.trim() ? undefined : null)
      : options.backgroundProvider,
  }));

  const sessionDir = sessionKernel.sessionsDir(pocketDir);
  let session = null;
  if (fs.existsSync(sessionDir)
    && fs.readdirSync(sessionDir).some((name) => name.endsWith('.ctxsession.md'))) {
    let state;
    try {
      state = taskState.deriveTaskState(pocketDir, null, {
        projectDir: options.projectDir,
        snapshot,
      });
    } catch (error) {
      if (!error || error.code !== 'TASK_NOT_FOUND') throw error;
    }
    if (state) {
      const capsulePath = path.join(sessionDir, state.taskId + '.ctxsession.md');
      if (fs.existsSync(capsulePath)) {
        session = sessionKernel.preflight(pocketDir, {
          projectDir: options.projectDir,
          taskId: state.taskId,
          snapshot,
        });
      }
    }
  }
  const severity = { GO: 0, ASK: 1, STOP: 2 };
  const verdicts = [contract.verdict];
  if (session) verdicts.push(session.verdict);
  const verdict = verdicts.sort((a, b) => severity[b] - severity[a])[0];
  const reasonCodes = [...new Set(contract.reasonCodes.concat(session ? session.reasonCodes : []))];
  const report = {
    schema: PREFLIGHT_SCHEMA,
    task: typeof task === 'string' && task.trim() ? task.trim() : null,
    snapshotId: snapshot.snapshotId,
    workingTree: snapshot.git,
    quality,
    contract,
    // 一句话判定：preflight 的消费方（Agent / CI）先看这个，再看细节。
    verdict,
    reasonCodes,
  };
  if (session) report.session = session;
  return report;
}

module.exports = { buildPreflight, PREFLIGHT_SCHEMA };
