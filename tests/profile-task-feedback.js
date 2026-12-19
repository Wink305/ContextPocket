#!/usr/bin/env node
'use strict';

/**
 * 3.10 真实脱敏项目任务反馈闭环（手工脚本，不进 npm test）
 *
 * 用法：
 *   node tests/profile-task-feedback.js <projectDir> [--json] [--keep]
 *
 * 做什么（只在 os.tmpdir() 的脱敏副本里做，原项目一个字节都不写）：
 *   1. 复用 tests/profile-real-project.js --keep 建真实脱敏口袋并保留临时目录；
 *   2. 写入一条来自 2026-12-02 真实工作记录的历史知识 K1（Windows 分支通过 cmd.exe /c start 打开 URL）；
 *   3. 对真实任务 `openDashboard Windows 分支 URL 截断 修复` 生成基线 Capsule；
 *   4. 显式导入该任务的 Task Outcome（改动文件、typecheck/HTTP 手工实测、缺失自动化回归、纠正 K1）；
 *   5. memory-diagnostics --outcome --propose 生成 task-feedback/v1 + maintenance-proposal/v1；
 *   6. 把可落盘的 ChangeSet 保存后走 review --changeset --apply --approve 审批写回，验证 K1 变为 superseded。
 *
 * 边界：结果来自真实项目文件与真实 CLI 输出；user-report 测试只记录为报告，不冒充工具实测。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CLI = path.join(ROOT, 'bin', 'context-pocket.js');
const PROFILE = path.join(ROOT, 'tests', 'profile-real-project.js');

const ARGV = process.argv.slice(2);
const JSON_OUT = ARGV.includes('--json');
const KEEP = ARGV.includes('--keep');
const projectArg = ARGV.find((arg) => !arg.startsWith('--'));
if (!projectArg) {
  console.error('usage: node tests/profile-task-feedback.js <projectDir> [--json] [--keep]');
  process.exit(2);
}
const PROJECT_DIR = path.resolve(projectArg);

function runNode(script, args, cwd) {
  const result = spawnSync(process.execPath, [script].concat(args), {
    cwd: cwd || ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 240000,
  });
  return { code: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

function parseJson(result, label) {
  const line = String(result.stdout || '').trim().split('\n').filter(Boolean).pop();
  try {
    return JSON.parse(line);
  } catch (e) {
    throw new Error(label + ' did not return JSON: code=' + result.code + ' stdout=' + String(result.stdout).slice(0, 400) + ' stderr=' + String(result.stderr).slice(0, 400));
  }
}

function main() {
  const startedAt = Date.now();
  let workDir = null;
  try {
    const profile = runNode(PROFILE, [PROJECT_DIR, '--keep'], ROOT);
    if (profile.code !== 0) throw new Error('profile-real-project failed: ' + profile.stderr.slice(0, 400));
    const keptLine = String(profile.stdout).split(/\r?\n/).find((line) => line.startsWith('kept: '));
    if (!keptLine) throw new Error('profile-real-project --keep did not report a kept directory');
    workDir = keptLine.slice('kept: '.length).trim();
    const projectDir = path.join(workDir, 'project');
    const pocketDir = path.join(projectDir, 'ContextPocket');

    // 历史知识：真实记录里明确被弃用的旧实现。
    const knowledge = [
      '# Knowledge · K1',
      '',
      '## K1 · Windows 分支通过 cmd.exe 打开浏览器',
      '- Topic: index.ts/openDashboard',
      '- Kind: pitfall',
      '- Status: active',
      '- Confidence: observed',
      '- Sources: T1',
      '- Updated: 2026-12-02',
      '',
      '### Facts',
      '- Windows 分支通过 `cmd.exe /c start` 打开仪表盘 URL。',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(pocketDir, 'knowledge.md'), knowledge, 'utf8');

    const rebuild = runNode(CLI, ['graph', 'rebuild', '--json', '--dir', projectDir], projectDir);
    if (rebuild.code !== 0) throw new Error('graph rebuild failed: ' + rebuild.stdout.slice(0, 300) + rebuild.stderr.slice(0, 300));

    const task = 'openDashboard Windows 分支 URL 截断 修复';
    const capsuleFile = path.join(workDir, 'capsule.json');
    const packed = runNode(CLI, ['pack', task, '--capsule', '--out', capsuleFile, '--json', '--dir', projectDir], projectDir);
    if (packed.code !== 0) throw new Error('pack --capsule failed: ' + packed.stderr.slice(0, 300));
    const capsule = JSON.parse(fs.readFileSync(capsuleFile, 'utf8'));

    const outcome = {
      schema: 'task-outcome/v1',
      capsuleId: capsule.snapshot.sourceSnapshotHash,
      snapshotId: capsule.snapshot.sourceSnapshotHash,
      task: task,
      changedFiles: ['index.ts', 'tsconfig.json', 'sources.ts', 'dashboard.js'],
      tests: [
        { id: 'npm run typecheck', reportedExit: 0, sourceKind: 'user-report' },
        { id: 'manual HTTP probe /api/health /api/agents /api/stats /api/daily', reportedExit: 0, sourceKind: 'user-report' },
      ],
      usedSources: ['openDashboard', '不访问外网'],
      missingEvidence: ['没有自动化回归测试，只有 typecheck 与手工 HTTP 实测'],
      corrections: ['K1'],
      userConfirmed: true,
    };
    const outcomeFile = path.join(workDir, 'task-outcome.json');
    fs.writeFileSync(outcomeFile, JSON.stringify(outcome, null, 2), 'utf8');

    const outcomeRun = runNode(CLI, ['memory-diagnostics', '--outcome', outcomeFile, '--capsule-file', capsuleFile, '--propose', '--json', '--dir', projectDir], projectDir);
    if (outcomeRun.code !== 0) throw new Error('memory-diagnostics --outcome failed: ' + outcomeRun.stdout.slice(0, 500) + outcomeRun.stderr.slice(0, 300));
    const outcomeDoc = parseJson(outcomeRun, 'memory-diagnostics --outcome');
    if (!outcomeDoc.converted || !outcomeDoc.changeSet) throw new Error('proposal did not convert to a ChangeSet: ' + JSON.stringify(outcomeDoc.convertError || outcomeDoc.conversionCode));

    const changeSetFile = path.join(workDir, 'proposal-changeset.json');
    fs.writeFileSync(changeSetFile, JSON.stringify(outcomeDoc.changeSet, null, 2), 'utf8');
    const changeIds = outcomeDoc.changeSet.changes.map((change) => change.id);
    const applyRun = runNode(CLI, ['review', '--changeset', changeSetFile, '--apply', '--approve', changeIds.join(','), '--json', '--dir', projectDir], projectDir);
    if (applyRun.code !== 0) throw new Error('review --changeset --apply failed: ' + applyRun.stdout.slice(0, 400) + applyRun.stderr.slice(0, 300));
    const applied = parseJson(applyRun, 'review --changeset');

    const afterKnowledge = fs.readFileSync(path.join(pocketDir, 'knowledge.md'), 'utf8');
    const k1Superseded = /## K1[\s\S]*?- Status: superseded/.test(afterKnowledge);

    const report = {
      project: path.basename(PROJECT_DIR),
      node: process.version,
      capsule: {
        schema: capsule.schema,
        bytes: fs.statSync(capsuleFile).size,
        hardConstraints: (capsule.hardConstraints || []).length,
        directEvidence: (capsule.directEvidence || []).length,
        omissions: (capsule.omissions || []).length,
        complete: capsule.complete,
      },
      feedback: {
        schema: outcomeDoc.feedback.schema,
        usedMatched: outcomeDoc.feedback.usedSources.matched.length,
        usedUnmatched: outcomeDoc.feedback.usedSources.unmatched.length,
        unusedIsNotUseless: outcomeDoc.feedback.unusedIsNotUseless,
        tests: outcomeDoc.feedback.tests.map((entry) => ({ id: entry.id, treatedAs: entry.treatedAs, sourceKind: entry.sourceKind })),
        changedNotInCapsule: outcomeDoc.feedback.fileDelta.notInCapsule,
        missingEvidence: outcomeDoc.feedback.missingEvidence,
        corrections: outcomeDoc.feedback.corrections,
      },
      proposal: {
        schema: outcomeDoc.proposal.schema,
        id: outcomeDoc.proposal.id,
        approvalId: outcomeDoc.proposal.approvalId,
        actions: outcomeDoc.proposal.actions.map((action) => ({ action: action.action, target: action.target })),
        converted: outcomeDoc.converted,
        changeIds: changeIds,
        skipped: outcomeDoc.skipped || [],
      },
      approval: {
        ok: applied.ok === true,
        appliedIds: applied.applied && applied.applied.appliedIds,
        k1Superseded: k1Superseded,
      },
      elapsedMs: Date.now() - startedAt,
      kept: KEEP ? workDir : null,
    };

    console.log('TaskFeedbackLoop · ' + report.project + ' · node ' + report.node);
    console.log('');
    console.log('Capsule: ' + report.capsule.bytes + ' B / complete=' + report.capsule.complete
      + ' / hard=' + report.capsule.hardConstraints + ' / evidence=' + report.capsule.directEvidence
      + ' / omissions=' + report.capsule.omissions);
    console.log('Feedback: used=' + report.feedback.usedMatched + '+' + report.feedback.usedUnmatched
      + ' / 未使用不等于无用=' + report.feedback.unusedIsNotUseless
      + ' / tests=' + report.feedback.tests.map((entry) => entry.id + ':' + entry.treatedAs).join('; '));
    console.log('Proposal ' + report.proposal.id + ': ' + report.proposal.actions.map((entry) => entry.action + '(' + entry.target + ')').join(', '));
    console.log('Approval: ok=' + report.approval.ok + ' / applied=' + JSON.stringify(report.approval.appliedIds)
      + ' / K1 superseded=' + report.approval.k1Superseded
      + ' / 耗时 ' + report.elapsedMs + ' ms');
    if (JSON_OUT) {
      console.log('');
      console.log(JSON.stringify(report, null, 2));
    }
    if (!KEEP) {
      try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (e) { /* 临时目录交给 OS 回收 */ }
    }
    if (!report.approval.ok || !report.approval.k1Superseded) process.exit(1);
  } catch (error) {
    if (!KEEP && workDir) {
      try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    }
    console.error(String((error && error.stack) || error));
    process.exit(1);
  }
}

main();