'use strict';

/**
 * TaskBench（3.9 §9.1 第三层：真实任务的返工、补充上下文、完成结果）
 *
 * 手工基准，不进 `npm test`（与 `profile-*.js` 同档）：它要花真实模型的钱，
 * 不能拖慢每次回归。
 *
 * 硬规则（PLAN §9.1 / §12）：真实任务的成功率只能由真实模型产生。
 * 没有配置 `CP_TASKBENCH_CMD` 时只打印 SKIPPED，不输出任何成功率数字；
 * `--self-test` 用内置 stub 模型验证「打分 / 返工轮数 / 展开次数」的机制，
 * 输出明确标注 stub，绝不冒充模型结果。
 *
 * 用法：
 *   node tests/task-bench.js --self-test
 *   CP_TASKBENCH_CMD="node my-adapter.js" node tests/task-bench.js [--dir <pocket>] [--tasks <tasks.json>] [--budget 8192] [--rounds 2] [--json]
 *
 * 模型适配器协议：从 stdin 读整段 prompt，向 stdout 写答案正文，退出码 0 视为有答案。
 * 任务文件形状：[{ "id": "...", "query": "...", "expect": ["..."], "forbid": ["..."] }]
 *   expect：答案必须全部包含的锚定文本；forbid：答案不得包含的文本（被取代的旧决策等）。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const capsuleMod = require(path.join(ROOT, 'lib', 'context-capsule'));
const { buildContextPack } = require(path.join(ROOT, 'lib', 'context-pack'));
const { makeLinkedPocket, cleanup, writePocketFile } = require('./harness');

const SCHEMA = 'task-bench/v1';
const DEFAULT_BUDGET = 8192;
const DEFAULT_ROUNDS = 2;
const DEFAULT_EXPAND_PER_ROUND = 2;

const LONG_RED_LINE = '> 这条红线写得很长，用来把字节预算吃掉，确保后续区块必须被裁剪进 omissions 而不是静默消失。';

/** 与 MemoryBench 同一份夹具 + 三条可锚定的 🔒 红线（紧预算下必有带锚 omissions）。 */
function makeTaskPocket(tag) {
  const { pocketDir } = makeLinkedPocket(tag);
  const file = path.join(pocketDir, 'absolute.md');
  const base = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
  const blocks = ['零依赖', '不改契约', '只读'].map((gist, index) => (
    '## 🔒 T' + (index + 1) + ' · ' + gist + '\n' + LONG_RED_LINE
  ));
  writePocketFile(pocketDir, 'absolute.md', base + '\n\n' + blocks.join('\n\n') + '\n');
  return pocketDir;
}

const DEFAULT_TASKS = [
  { id: 'red-line', query: '零依赖这条红线是什么', expect: ['不得引入运行时依赖'], forbid: [] },
  { id: 'current-decision', query: '当前采用的检索决策', expect: ['图扩展保留倒排'], forbid: ['倒排，零依赖'] },
  { id: 'evidence', query: '倒排索引', expect: ['倒排索引'], forbid: [] },
];

function compact(text) {
  return String(text == null ? '' : text).replace(/\s+/g, '');
}

function itemText(item) {
  if (!item) return '';
  if (typeof item.text === 'string') return item.text;
  if (typeof item.what === 'string') return item.what;
  return '';
}

/** Capsule → 给模型看的纯文本。只渲染已入选内容与缺口名，不解释内部计数。 */
function renderCapsule(capsule) {
  const lines = [];
  const push = (title, items) => {
    if (!items || items.length === 0) return;
    lines.push('## ' + title);
    for (const item of items) {
      const text = itemText(item).trim();
      if (text) lines.push('- ' + text);
    }
    lines.push('');
  };
  push('硬约束', capsule.hardConstraints);
  push('当前决策', capsule.decisions);
  push('直接证据', capsule.directEvidence);
  push('测试与文件', capsule.testsAndFiles);
  push('冲突', capsule.conflicts);
  push('已知缺口', capsule.gaps);
  if (capsule.omissions && capsule.omissions.length > 0) {
    lines.push('## 未展开（可申请补充）');
    for (const item of capsule.omissions) lines.push('- ' + String(item.what || '').trim());
    lines.push('');
  }
  return lines.join('\n').trim();
}

function buildPrompt(query, context, state) {
  const parts = [
    '你是一名只依据给定上下文回答的助理。上下文没有的信息就回答“不知道”，不要猜。',
    '',
    '[上下文]',
    context,
    '[/上下文]',
  ];
  if (state && state.expanded) parts.push('', '（上一轮回答不正确，下面是补充展开的内容，请据此重答。）');
  else if (state && state.retry) parts.push('', '（上一轮回答没有通过校验，请重新阅读上下文后再答；不确定就回答“不知道”。）');
  parts.push('', '问题：' + query, '', '只输出答案正文。');
  return parts.join('\n');
}

function scoreAnswer(answer, task) {
  const text = compact(answer);
  const missing = (task.expect || []).filter((needle) => text.indexOf(compact(needle)) === -1);
  const leaked = (task.forbid || []).filter((needle) => text.indexOf(compact(needle)) !== -1);
  return { pass: missing.length === 0 && leaked.length === 0, missing: missing, leaked: leaked };
}

function spawnModel(command, prompt, timeoutMs) {
  const result = spawnSync(command, {
    shell: true,
    input: prompt,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) return { ok: false, error: result.error.message };
  if (result.status !== 0) {
    const stderr = String(result.stderr || '').trim().slice(0, 400);
    return { ok: false, error: 'exit ' + result.status + (stderr ? ': ' + stderr : '') };
  }
  return { ok: true, answer: String(result.stdout || '').trim() };
}

/**
 * 跑一组任务。`options.model(prompt) => {ok, answer, error}` 由调用方注入：
 * 真实运行时是子进程适配器，`--self-test` 时是 stub。
 */
function runBench(options) {
  const tasks = options.tasks;
  const results = [];
  for (const task of tasks) {
    let capsule;
    try {
      capsule = capsuleMod.buildCapsule(options.pocketDir, task.query, {
        maxBytes: options.budget,
        backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
      });
    } catch (error) {
      results.push({
        id: task.id,
        pass: false,
        rounds: 0,
        expansions: 0,
        contextBytes: 0,
        missing: task.expect || [],
        leaked: [],
        error: error.code || error.message,
      });
      continue;
    }
    let context = renderCapsule(capsule);
    let rounds = 0;
    let expansions = 0;
    let expandedOnce = false;
    let last = { pass: false, missing: [], leaked: [] };
    let failure = null;
    let cursor = 0;

    while (rounds < options.rounds) {
      rounds += 1;
      const out = options.model(buildPrompt(task.query, context, { retry: rounds > 1, expanded: expandedOnce }));
      if (!out.ok) {
        failure = out.error;
        break;
      }
      last = scoreAnswer(out.answer, task);
      if (last.pass) break;
      if (rounds >= options.rounds) break;

      // 回答不对：把 capsule 里记过的 omissions 逐条展开，最多 maxExpandPerRound 条。
      // `NOTHING_TO_EXPAND` 是「这条遗漏在当前图里没有可展开节点」，跳过继续；
      // 其他错误（STALE_CAPSULE / INVALID_CAPSULE）才是真失败，立即停。
      // 没有可展开内容时仍然重答一轮（返工轮数如实计），但不虚增 expansion。
      let added = 0;
      while (added < options.expandPerRound && cursor < (capsule.omissions || []).length) {
        const index = cursor;
        cursor += 1;
        let expanded;
        try {
          expanded = capsuleMod.expandCapsule(capsule, { kind: 'omission', index: index }, { pocketDir: options.pocketDir });
        } catch (error) {
          if (error.code === 'NOTHING_TO_EXPAND') continue;
          failure = error.code || error.message;
          break;
        }
        const texts = (expanded.added || []).map(itemText).map((text) => text.trim()).filter(Boolean);
        if (texts.length === 0) continue;
        context += '\n\n## 补充展开\n' + texts.map((text) => '- ' + text).join('\n');
        expandedOnce = true;
        expansions += 1;
        added += 1;
      }
      if (failure) break;
    }

    results.push({
      id: task.id,
      pass: !!last.pass,
      rounds: rounds,
      expansions: expansions,
      contextBytes: Buffer.byteLength(context, 'utf8'),
      missing: last.missing,
      leaked: last.leaked,
      error: failure,
    });
  }

  const passed = results.filter((item) => item.pass).length;
  return {
    schema: SCHEMA,
    label: options.label,
    pocket: options.pocketDir,
    tasks: results,
    summary: {
      total: results.length,
      passed: passed,
      reworkRounds: results.reduce((sum, item) => sum + Math.max(0, item.rounds - 1), 0),
      expansions: results.reduce((sum, item) => sum + item.expansions, 0),
      note: '单次运行，只描述本次任务结果，不构成普遍成功率承诺。',
    },
  };
}

function resolvePocketDir(dir) {
  const resolved = path.resolve(dir);
  const nested = path.join(resolved, 'ContextPocket');
  return fs.existsSync(nested) ? nested : resolved;
}

function printReport(report) {
  console.log('');
  console.log('TaskBench · ' + report.label + ' · node ' + process.version);
  console.log('');
  console.log('| task | pass | rounds | expansions | context B | missing | leaked |');
  console.log('|---|---|---|---|---|---|---|');
  for (const item of report.tasks) {
    console.log('| ' + [
      item.id,
      item.pass ? 'yes' : 'no',
      item.rounds,
      item.expansions,
      item.contextBytes,
      item.missing.join(' / ') || '-',
      item.leaked.join(' / ') || '-',
    ].join(' | ') + ' |');
  }
  console.log('');
  const errors = report.tasks.filter((item) => item.error);
  if (errors.length > 0) {
    console.log('  task errors:');
    for (const item of errors) console.log('  - ' + item.id + ': ' + item.error);
    console.log('');
  }
  console.log('  ' + report.summary.passed + '/' + report.summary.total + ' passed · '
    + report.summary.reworkRounds + ' rework round(s) · ' + report.summary.expansions + ' expansion(s)');
  console.log('  ' + report.summary.note);
  console.log('');
}

function parseArgs(argv) {
  const options = {
    selfTest: false,
    json: false,
    dir: null,
    tasksFile: null,
    budget: DEFAULT_BUDGET,
    rounds: DEFAULT_ROUNDS,
    expandPerRound: DEFAULT_EXPAND_PER_ROUND,
    timeoutMs: 120000,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--dir') options.dir = argv[++i];
    else if (arg === '--tasks') options.tasksFile = argv[++i];
    else if (arg === '--budget') options.budget = Number(argv[++i]);
    else if (arg === '--rounds') options.rounds = Number(argv[++i]);
    else if (arg === '--expand-per-round') options.expandPerRound = Number(argv[++i]);
    else if (arg === '--timeout') options.timeoutMs = Number(argv[++i]);
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error('unknown argument: ' + arg);
  }
  if (!Number.isFinite(options.budget) || options.budget < 256) throw new Error('--budget must be >= 256');
  if (!Number.isFinite(options.rounds) || options.rounds < 1) throw new Error('--rounds must be >= 1');
  if (!Number.isFinite(options.expandPerRound) || options.expandPerRound < 0) throw new Error('--expand-per-round must be >= 0');
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 1) throw new Error('--timeout must be >= 1');
  return options;
}

function loadTasks(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('tasks file must be a non-empty array');
  return parsed.map((task, index) => {
    if (!task || typeof task.query !== 'string' || !task.query.trim()) {
      throw new Error('task #' + (index + 1) + ' has no query');
    }
    return {
      id: String(task.id || 'task-' + (index + 1)),
      query: task.query,
      expect: Array.isArray(task.expect) ? task.expect : [],
      forbid: Array.isArray(task.forbid) ? task.forbid : [],
    };
  });
}

function selfTest() {
  const pocketDir = makeTaskPocket('task-bench-self');
  const seen = Object.create(null);
  const stub = (prompt) => {
    if (prompt.indexOf('零依赖这条红线是什么') !== -1) return { ok: true, answer: '不得引入运行时依赖' };
    if (prompt.indexOf('当前采用的检索决策') !== -1) {
      seen.decision = (seen.decision || 0) + 1;
      return { ok: true, answer: seen.decision === 1 ? '倒排，零依赖' : '图扩展保留倒排' };
    }
    return { ok: true, answer: '不知道' };
  };

  const report = runBench({
    pocketDir: pocketDir,
    tasks: DEFAULT_TASKS,
    budget: 256,
    rounds: 2,
    expandPerRound: 2,
    model: stub,
    label: 'self-test (stub model)',
  });

  const byId = new Map(report.tasks.map((item) => [item.id, item]));
  const failures = [];
  const check = (name, condition) => { if (!condition) failures.push(name); };

  check('red-line: correct answer passes in one round',
    byId.get('red-line').pass === true && byId.get('red-line').rounds === 1);
  check('current-decision: a leaked superseded text is rejected, then the retry passes',
    byId.get('current-decision').pass === true && byId.get('current-decision').rounds === 2
      && byId.get('current-decision').leaked.length === 0);
  check('evidence: an unknown answer is a failure, not a pass',
    byId.get('evidence').pass === false && byId.get('evidence').rounds === 2);
  check('no expansion is invented when nothing is expandable',
    report.summary.expansions === 0);
  check('rework rounds are counted, not hidden',
    report.summary.reworkRounds === 2);

  if (failures.length > 0) {
    console.error('TaskBench self-test FAILED:');
    for (const name of failures) console.error('  - ' + name);
    printReport(report);
    return 1;
  }
  console.log('TaskBench self-test PASS · 5 checks · stub model only, not a model result');
  return 0;
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('TaskBench: ' + error.message);
    return 2;
  }
  if (options.help) {
    console.log('Usage: node tests/task-bench.js [--self-test] [--dir <pocket>] [--tasks <json>] [--budget N] [--rounds N] [--expand-per-round N] [--timeout ms] [--json]');
    console.log('Without CP_TASKBENCH_CMD this prints SKIPPED and reports no success rate.');
    return 0;
  }

  try {
    if (options.selfTest) return selfTest();

    const command = process.env.CP_TASKBENCH_CMD || '';
    if (!command.trim()) {
      console.log('TaskBench: SKIPPED — no model configured (CP_TASKBENCH_CMD is unset).');
      console.log('No success rate is reported without a real model.');
      console.log('Set CP_TASKBENCH_CMD to a command that reads the prompt from stdin and writes the answer to stdout.');
      return 0;
    }

    const pocketDir = options.dir ? resolvePocketDir(options.dir) : makeTaskPocket('task-bench-run');
    const tasks = options.tasksFile ? loadTasks(path.resolve(options.tasksFile)) : DEFAULT_TASKS;
    const label = (process.env.CP_TASKBENCH_LABEL || command).slice(0, 60);

    const report = runBench({
      pocketDir: pocketDir,
      tasks: tasks,
      budget: options.budget,
      rounds: options.rounds,
      expandPerRound: options.expandPerRound,
      label: label,
      model: (prompt) => spawnModel(command, prompt, options.timeoutMs),
    });

    if (options.json) console.log(JSON.stringify(report));
    else printReport(report);
    return report.summary.passed === report.summary.total ? 0 : 1;
  } finally {
    cleanup();
  }
}

if (require.main === module) {
  process.exitCode = main();
}