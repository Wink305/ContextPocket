#!/usr/bin/env node
'use strict';

/**
 * ContextPocket CLI
 *
 * Usage:
 *   context-pocket-quan bootstrap [--project-type <type>] [--mode <full|lite>] [--language <zh|en>]
 *   context-pocket-quan verify [--quiet]
 *   context-pocket-quan sync [--auto] [--dry-run] [--last-n <N>] [--quiet]
 *   context-pocket-quan status
 *   context-pocket-quan recall <T-id>
 *   context-pocket-quan recall --since <T> --until <T> [--from <date>] [--to <date>]
 *   context-pocket-quan diff <T-a> <T-b>
 *   context-pocket-quan search <keyword>
 *   context-pocket-quan pack <task> [--max-chars <N>] [--limit <N>]
 *   context-pocket-quan why <file-path> [--limit <N>]
 *   context-pocket-quan check-conflicts
 *   context-pocket-quan log append --gist "..." --tags "a,b" --user "..." --action "..."
 *   context-pocket-quan log amend <T-id> --user "..." [--action "..."]
 *   context-pocket-quan absolute add --text "..." [--gist "..."]
 *   context-pocket-quan req add "text" [--tags "a,b"] [--uncertain] [--impl "file1,file2"]
 *   context-pocket-quan decision add --title "..." --context "..." --options "..." --decision "..."
 *   context-pocket-quan archive [--keep-last <N>] [--dry-run]
 *   context-pocket-quan repair [--dry-run] [--apply-refs] [--author <text>]
 *   context-pocket-quan state update [--summary "..."] [--next-step "..."] [--pitfall "..."]
 *   context-pocket-quan preferences update --key "..." --value "..."
 *   context-pocket-quan code-map update
 *   context-pocket-quan merge --from <pocketDir> [--dry-run] [--include-archive]
 *   context-pocket-quan migrate [--to v<N>|latest] [--dry-run] [--list]
 *   context-pocket-quan install-hook
 *   context-pocket-quan uninstall-hook
 *   context-pocket-quan handoff
 *   context-pocket-quan help
 *   context-pocket-quan --version          (aliases: -v, "context-pocket-quan version")
 *
 *   Any command above accepts --json for machine-readable output (one JSON
 *   line on stdout, no colors; exit codes unchanged).
 *
 * Zero-dependency Node.js script. Works with Node.js 14+.
 */

const path = require('path');
const fs = require('fs');
const { findPocketDir, readConfig, stripPlaceholders, intOption, toTId, getProjectRoot } = require('../lib/core');
const { POCKET_DIR_NAME } = require('../lib/constants');
const { parseAll } = require('../lib/parser');
const { verify } = require('../lib/validator');
const {
  appendLogBlock,
  amendLogBlock,
  addRequirement,
  addDecision,
  addAbsoluteEntry,
  generateHandoff,
  archiveLog,
  updateState,
  updatePreferences,
  updateCodeMap,
} = require('../lib/writer');
const { formatVerifyResult, formatStatus, colorize, formatSearchHitLines } = require('../lib/formatter');
const { bootstrap } = require('../lib/bootstrap');
const { recall, recallWindow, diff, searchAny, why, checkConflicts, resolveRankMode } = require('../lib/query');
const { buildContextPack, buildContract } = require('../lib/context-pack');
const { buildCapsule } = require('../lib/context-capsule');
const { verifyCtxpack } = require('../lib/context-contract');
const contextCompiler = require('../lib/context-compiler');
const contextFrame = require('../lib/context-frame');
const contextCover = require('../lib/context-cover');
const contextProfile = require('../lib/model-profile');
const memorySnapshot = require('../lib/memory-snapshot');
const { buildPreflight } = require('../lib/preflight');
const { reviewMemory } = require('../lib/memory-ir');
const sessionKernel = require('../lib/session-kernel');
const agentMerge = require('../lib/agent-merge');
const { checkMemoryQuality } = require('../lib/memory-quality');
const { previewChangeSet, applyChangeSet } = require('../lib/memory-changeset');
const { listChangedFiles, listDiffFiles } = require('../lib/working-tree');
const {
  buildContext,
  formatContextLines,
  graphQueryOptions,
  expandGraph,
  searchNodeIds,
  formatExpansionLines,
  readGraph,
  writeGraphCache,
  verifyGraphCache,
} = require('../lib/links');
const { runMigration, listMigrations } = require('../lib/migrate');
const { repairLogIds } = require('../lib/repair');
const { installPreCommitHook, uninstallPreCommitHook } = require('../lib/hooks');
const { sync: syncPocket } = require('../lib/sync');
const { buildIndex } = require('../lib/indexer');
const { distill } = require('../lib/distill');
const distillCandidates = require('../lib/distill-candidate');
const { deriveFileRelations } = require('../lib/file-relations');
const { importSession, importWorkbuddyMemory } = require('../lib/importer');
const councilMinutesLib = require('../lib/council-minutes');
const { toList, textOption, sectionFields, turnFields, hasAnySection, stateUpdateFields } = require('../lib/fields');
const { describeWhen, describeWhenLine } = require('../lib/when');
const { afterWrite } = require('../lib/lifecycle');
const { pkgVersion } = require('../lib/version');
const graphQuery = require('../lib/graph-query');
const policy = require('../lib/policy');
const scenarioAnalysis = require('../lib/scenario-analysis');
const memoryDiagnostics = require('../lib/memory-diagnostics');
const intentLedger = require('../lib/intent');
const { resolveEditionMode } = require('../lib/quan-modes');
const {
  getHubDir,
  getHubFile,
  registerProject,
  removeProject,
  listProjects,
  findProjects,
  setGlobalPref,
  getGlobalPref,
  searchProjects,
} = require('../lib/userhub');

// ============================================================
// 解析命令行参数
// ============================================================

// 明确"带值"的选项名。有了这份表才能正确解析：
//   --gist -weird        → gist 的值是 "-weird"（旧实现把它当新 flag，值丢失）
//   --key --value        → key 是布尔 true，不会被误喂下一个 flag
const VALUE_OPTIONS = new Set([
  'action', 'append-summary', 'approve', 'attachments', 'author', 'basis', 'candidate', 'changeset', 'commits', 'conflicts', 'consequences', 'format',
  'context', 'decision', 'decisions', 'dir', 'drift-last-n', 'f', 'file', 'file-path',
  'expand',   'from', 'gist', 'id', 'impl', 'key', 'keyword', 'keep-last', 'language', 'last-n', 'limit', 'max-chars', 'max-tokens', 'diff-base', 'edition-mode',
  'mode', 'next-step', 'offset', 'options', 'pitfall', 'pitfalls', 'preferences', 'project-type', 'rank', 'recent-keep', 'rollback', 'source', 'claim', 'ttl', 'depth', 'max-nodes', 'max-visited', 'as-of', 'scope', 'contract-a', 'contract-b',
  'base-snapshot', 'author', 'plan-id', 'base-snapshot-hash', 'scenario', 'now',
  'since', 'status', 'summary', 'supersedes', 't', 't-a', 't-b', 't-id', 'tags', 'task', 'text', 'title', 'to', 'truncate', 'type', 'uncertain',
  'until', 'user', 'value', 'when', 'gitignore', 'out', 'hard-budget-ratio',
  'mutate', 'outcome', 'capsule-file', 'baseline', 'max-independent', 'max-paths',
  'answers', 'call-id', 'goal', 'issuer', 'model', 'reason', 'task-id', 'actor',
  'adapter', 'issued-at', 'next-action',
  'before', 'after', 'relations', 'backend', 'profile', 'accept-gap', 'level', 'obligation',
  'agent', 'agent-id', 'role', 'lease', 'lease-id', 'cap', 'cap-id', 'parent-cap', 'parent-cap-id',
  'keys-dir', 'ttl-minutes', 'max-depth', 'expires-at', 'snapshot', 'frame-id', 'trust-domain',
  'trust-ceiling', 'display-name', 'max-bytes', 'kind', 'target', 'anchors', 'files', 'evidence',
  'seen-tags', 'op-file', 'result', 'result-file', 'result-id', 'resolve', 'resolution', 'recorded-at',
  'jobs', 'base', 'head', 'run', 'max-hops', 'root', 'report-format', 'provider', 'provider-dir',
  'source-file', 'source-hash', 'diff-base', 'text',
  'redact', 'redact-reason', 'roots', 'frames', 'sessions', 'receipts', 'max-edges', 'signing-key', 'packet-id', 'canaries', 'anchor',
  'export', 'bundle', 'checkpoint',
  'consistency', 'k', 'subagent-edition', 'council-minutes', 'minutes-file', 'council-id', 'topic', 'participants', 'statements', 'conclusions', 'date', 'source-dir', 'memory-dir',
]);

// 纯开关型选项：绝不吞掉后面的裸词（旧实现会把 `--quiet rebuild` 里的
// "rebuild" 当成 quiet 的值，导致开关失效）
const BOOL_OPTIONS = new Set([
  'apply-refs', 'apply', 'auto', 'auto-suggest', 'candidates', 'diff', 'drift', 'dry-run', 'force', 'full', 'help', 'h', 'include-archive', 'interactive', 'json', 'list', 'list-only', 'no-conflict-check', 'no-hub', 'no-index', 'semantic',
  'no-diff', 'quiet', 'read', 'rebuild', 'trust', 'check', 'audit', 'verify', 'version', 'v', 'with-context', 'contract', 'capsule',
  'explain', 'propose', 'strict', 'init', 'core', 'workspace', 'offline',
  'compile', 'layout', 'layout-plan-only', 'no-cache', 'save', 'record',
  'assume-concurrent', 'no-sign', 'all', 'shape', 'sign', 'replace', 'parallel', 'hide-source-root',
]);

// 真实存在的两段式命令。只有落在这些组合里的第二个词才当子命令，
// 否则 `context-pocket-quan search update` 会把 "update" 从关键词里吞掉。
const SUBCOMMANDS_BY_COMMAND = {
  log: ['append', 'amend'],
  absolute: ['add'],
  req: ['add'],
  decision: ['add'],
  state: ['update'],
  preferences: ['update'],
  prefs: ['update'],
  'code-map': ['update'],
  codemap: ['update'],
  graph: ['rebuild', 'verify', 'show', 'path', 'impact', 'timeline', 'diff', 'lint', 'stats', 'merkle',
    'deps-of', 'evidence-for', 'claims-by-file', 'tests-for-claim', 'active-at', 'conflicts', 'orphans', 'relations',
    'belief', 'drift', 'dedupe', 'check', 'why-not', 'what-changed',
    'evidence', 'test-select', 'projection'],
  intent: ['open', 'list', 'close'],
  contract: ['verify'],
  frame: ['show', 'list', 'verify', 'audit', 'certify'],
  session: ['checkpoint', 'resume', 'continuity', 'verify', 'epistemic', 'preflight'],
  agent: ['dispatch', 'context', 'append', 'result', 'merge', 'status', 'conflicts', 'audit', 'inbox', 'council', 'cap'],
  proof: ['export', 'verify', 'import', 'promote'],
};

function isKnownOption(token) {
  if (!token || token === '-' || token === '--') return false;
  if (!token.startsWith('-')) return false;
  const name = token.replace(/^-+/, '').replace(/:$/, '').split('=')[0];
  return VALUE_OPTIONS.has(name) || BOOL_OPTIONS.has(name);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const result = {
    command: null,
    subcommand: null,
    options: {},
    positional: [],
  };
  let optionsTerminated = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    // `--` 之后全部按位置参数处理：`search -- --foo` 能搜到 "--foo"
    // （旧实现把 "--" 变成 options[''] ，后面的值全乱）
    if (optionsTerminated) {
      result.positional.push(arg);
      continue;
    }
    if (arg === '--') {
      optionsTerminated = true;
      continue;
    }
    if (arg === '-') {
      result.positional.push('-');
      continue;
    }

    if (arg.startsWith('-')) {
      const dashed = arg.startsWith('--');
      let key = dashed ? arg.slice(2) : arg.slice(1);
      // 容忍 `--gitignore: false` 这种从文档里抄来的写法：旧实现解析出的
      // 键名是 "gitignore:"，于是 --gitignore 从未生效，效果与文档相反
      key = key.replace(/:$/, '');

      const eq = key.indexOf('=');
      if (eq > -1) {
        const name = key.slice(0, eq);
        const value = key.slice(eq + 1);
        result.options[name] = value === '' ? true : value;
        continue;
      }

      const next = args[i + 1];
      if (VALUE_OPTIONS.has(key)) {
        // 已知值型选项：值本身以 "-" 开头也照收（`--gist -weird`），
        // 只有下一个 token 是"认识的其他选项"时才当作缺省
        if (next !== undefined && !isKnownOption(next)) {
          // --mutate 可重复（多个 Overlay 文件），其余值型选项保持"后者覆盖"
          if (key === 'mutate' && result.options[key] !== undefined) {
            const prev = result.options[key];
            result.options[key] = Array.isArray(prev) ? prev.concat([next]) : [prev, next];
          } else {
            result.options[key] = next;
          }
          i++;
        } else {
          result.options[key] = true;
        }
      } else if (BOOL_OPTIONS.has(key)) {
        result.options[key] = true;
      } else if (next !== undefined && !isKnownOption(next)) {
        // 未知选项保持旧行为：吃掉下一个裸词当值，避免新增选项时静默失效
        result.options[key] = next;
        i++;
      } else {
        result.options[key] = true;
      }
      continue;
    }

    if (!result.command) {
      result.command = arg;
      continue;
    }
    if (!result.subcommand && result.positional.length === 0) {
      const allowed = SUBCOMMANDS_BY_COMMAND[result.command];
      if (allowed && allowed.includes(arg)) {
        // 只有紧跟在命令后的第一个裸词才有资格当子命令
        result.subcommand = arg;
        continue;
      }
    }
    result.positional.push(arg);
  }

  return result;
}

// ============================================================
// --json：机器可读输出
// ============================================================
//
// SKILL.md 承诺 "Use --json for machine-readable output"，此前代码里并不存在。
// 契约：--json 时 stdout 只有一行 JSON（不带 ANSI 颜色、不带排版），
// 人类模式的信息量不减；退出码沿用人类模式（verify 报错 / 冲突 critical 仍为 1）。

function emitJson(payload, exitCode) {
  process.stdout.write(JSON.stringify(payload) + '\n');
  process.exit(exitCode || 0);
}

/** --json 下的失败出口：错误也是机器可读的一行 JSON，而不是带 emoji 的提示语 */
function failJson(options, message) {
  if (options && options.json) {
    emitJson({ ok: false, error: message }, 1);
  }
}

function ensurePocket(options) {
  const startDir = options.dir || process.cwd();
  const pocketDir = findPocketDir(startDir);
  if (!pocketDir) {
    failJson(options, 'No ContextPocket/ directory found. Run "context-pocket-quan bootstrap" first, or use --dir to specify a project path.');
    console.error(colorize('\n  ❌ Error:', 'red') + ' No ContextPocket/ directory found.');
    console.error('     Run "context-pocket-quan bootstrap" first, or use --dir to specify a project path.\n');
    process.exit(1);
  }
  return pocketDir;
}

function getProjectDir(options) {
  return options.dir ? path.resolve(options.dir) : process.cwd();
}

// toTId / intOption 来自 lib/core：CLI 与 MCP 共用同一套数值/编号归一规则，
// 否则 "limit: abc" 在 MCP 侧会变成 NaN 一路渗进截断阈值。

/**
 * "必填的文本选项"是否缺值。
 * `--gist` 写在行尾（或后面紧跟另一个 flag）时值是 true，
 * 直接拼进 Markdown 就会留下一个字面量 "true" 的记录 —— 这里统一判缺。
 * 判据本身在 lib/fields.js 的 textOption()，CLI 与 MCP 共用同一份。
 */
function missingValue(options, name) {
  return textOption(options, name) === undefined;
}

// 同一个概念在 CLI 里曾有几种拼写（T 号的 `--t-id` / `--t` / `--id`，文件路径的
// `--file-path` / `--file` / `-f`）。这些键都在 VALUE_OPTIONS 里，所以猜错的那一种会被
// parseArgs 正常解析、再被对应命令静默丢掉，报错于是谎称"你没传"。
// 下面按顺序取第一个**真的给了值**的写法；只写 flag 没给值不算传了 —— 那种情况仍然报
// "… is required"，那是实话。别名只扩接受面，不放宽校验。

/** 一个 T 号：长写法 `--t-id` 与 MCP 的 `tId` 同名（kebab-case），历史别名 `--t` / `--id` 继续可用。 */
const T_ID_OPTIONS = ['t-id', 't', 'id'];
function tIdOption(options) {
  return textOption(options, ...T_ID_OPTIONS);
}

/** 同上，但用于 `diff` 的两个号：名字直接对齐 MCP 的 tA / tB。 */
function tIdPairOption(options) {
  return { tA: textOption(options, 't-a'), tB: textOption(options, 't-b') };
}

/** 一个文件路径：长写法 `--file-path` 对齐 MCP 的 `filePath`，`--file` / `-f` 是既有写法。 */
const FILE_PATH_OPTIONS = ['file-path', 'file', 'f'];
function filePathOption(options) {
  return textOption(options, ...FILE_PATH_OPTIONS);
}

// ============================================================
// 命令：help
// ============================================================

// 帮助文本单源在 lib/help.js（命令清单/选项表/各命令 --help），这里只做渲染。
const { HELP_GROUPS, HELP_COL, HELP_OPTIONS, commandHelp, firstUseSteps } = require('../lib/quan-help');

function cmdHelp(options, positional = []) {
  const opts = options || {};
  const key = positional.join(' ').trim();
  if (key) {
    let text;
    try {
      text = commandHelp(key);
    } catch (e) {
      failJson(opts, 'No help for command "' + key + '". Run "context-pocket-quan help" for available commands.');
      console.error(colorize('\n  ❌ Error:', 'red') + ' No help for command "' + key + '"');
      console.error('     Run "context-pocket-quan help" for available commands.\n');
      process.exit(1);
    }
    if (opts.json) emitJson({ ok: true, command: key, text });
    console.log(text);
    return;
  }
  if (opts.json) {
    emitJson({
      ok: true,
      usage: 'context-pocket-quan <command> [options]',
      groups: HELP_GROUPS.map((g) => ({
        group: g.group,
        commands: g.commands.map((c) => ({ command: c[0], summary: c[1] })),
      })),
      options: HELP_OPTIONS.map((o) => ({ option: o[0], summary: o[1] })),
    });
  }

  const lines = [];
  lines.push('');
  lines.push(colorize('  ContextPocket CLI', 'bold'));
  lines.push('  Auto-record dev conversations into your project.');
  lines.push('');
  lines.push(colorize('  Usage:', 'bold'));
  lines.push('    context-pocket-quan <command> [options]');
  for (const g of HELP_GROUPS) {
    lines.push('');
    lines.push(colorize(`  ${g.group}:`, 'bold'));
    for (const [name, summary] of g.commands) {
      lines.push(`    ${name.padEnd(HELP_COL)}${summary}`);
    }
  }
  lines.push('');
  lines.push(colorize('  Options:', 'bold'));
  for (const [name, summary] of HELP_OPTIONS) {
    lines.push(`    ${name.padEnd(HELP_COL)}${summary}`);
  }
  lines.push('');
  lines.push('  Run "context-pocket-quan help <command>" or "context-pocket-quan <command> --help" for details.');
  lines.push('');
  console.log(lines.join('\n'));
}

/**
 * 命令：version（`--version` / `-v` / `context-pocket-quan version`）
 *
 * 只读 package.json（同一份判据在 lib/version.js，MCP 的 initialize 回包用它的
 * version），所以不需要 ContextPocket/ 目录、不碰家目录，装了就能问"我装的是哪版"。
 */
function cmdVersion(options) {
  const opts = options || {};
  const info = pkgVersion();
  if (opts.json) {
    emitJson({
      ok: true,
      name: 'context-pocket-quan',
      version: info.version,
      display: info.display,
      edition: info.edition,
      source: info.source,
      node: process.version,
    });
    return;
  }
  console.log('');
  // 标题行打对外展示版（DISPLAY_VERSION），完整 semver 在下一行 —— 与 Lite 入口同形。
  // 此前这里直接打 info.version，稳定版会把 2.1.0 原样亮给用户，违反 §12「对外两位」。
  console.log(colorize('  ContextPocket CLI', 'bold') + ' ' + info.display);
  console.log('    version: ' + info.version + ' (source: ' + (info.source === 'package.json'
    ? 'package.json'
    : 'built-in fallback (no package.json next to the binary)') + ')');
  console.log('    node:    ' + process.version);
  console.log('');
}

// ============================================================
// 命令：bootstrap
// ============================================================

function cmdBootstrap(options) {
  const projectDir = getProjectDir(options);
  // --no-hub：跳过 bootstrap 这次登记；后续写入的生命周期不受它约束。
  const noHub = !!options['no-hub'];

  // 幂等：已经有 ContextPocket/ 不是"失败"，而是"早就在记了"。激活方式是全自动的
  // （SKILL.md：用户永远不需要执行命令），用户表达开始记录的意图时项目大概率已有 pocket，
  // 退 1 会让 Agent 以为自己没资格继续记录。库层那道"拒绝覆盖"保护原样保留。
  const existingPocket = path.join(projectDir, POCKET_DIR_NAME);
  if (fs.existsSync(existingPocket) && fs.statSync(existingPocket).isDirectory()) {
    let hub = null;
    if (!noHub) {
      try {
        hub = registerProject(projectDir, {});
      } catch (e) { /* hub 不可用 → 如实为 null */ }
    }

    if (options.json) {
      emitJson({ ok: true, alreadyExists: true, projectDir, pocketDir: existingPocket, hub, hubSkipped: noHub });
    }
    console.log('');
    console.log(colorize('  ℹ️  ContextPocket/ already exists — nothing to create, keep recording.', 'cyan'));
    console.log(`     ${existingPocket}`);
    console.log(colorize('     Read index.md + state.md to pick up where the last session left off.', 'dim'));
    // 这一行不能省：文档告诉用户"去掉 --no-hub 重跑就能补登记"，而 bootstrap 幂等分支
    // 原本一句话都不提 hub，重跑之后用户在屏幕上找不到任何登记发生了的证据。
    if (noHub) {
      console.log(colorize(`     Hub: skipped (--no-hub) during this bootstrap call — nothing was written to ${getHubFile()}`, 'dim'));
    } else if (hub) {
      console.log(`     Hub: registered in ${getHubFile()}`);
    }
    console.log('');
    return;
  }

  try {
    const result = bootstrap(projectDir, {
      projectType: options['project-type'],
      mode: options.mode,
      language: options.language,
      // --gitignore false → pocket 数据进 git（跨设备同步用），默认忽略
      gitignore: options.gitignore !== undefined
        ? options.gitignore !== 'false' && options.gitignore !== false
        : undefined,
    });

    if (options.json) {
      let hub = null;
      if (!noHub) {
        try {
          hub = registerProject(projectDir, {
            projectType: result.projectType,
            mode: result.mode,
            latestT: 0,
          });
        } catch (e) { /* hub 不可用 → JSON 里如实为 null */ }
      }
      emitJson({
        ok: true,
        projectDir,
        pocketDir: result.pocketDir,
        projectType: result.projectType,
        mode: result.mode,
        language: result.language,
        filesCreated: result.filesCopied.length,
        files: result.filesCopied,
        gitignore: result.gitignore || null,
        warnings: result.warnings || [],
        hub,
        hubSkipped: noHub,
      });
    }

    console.log('');
    console.log(colorize('  ✅ ContextPocket initialized!', 'green'));
    console.log(`     Path: ${result.pocketDir}`);
    console.log(`     Project type: ${result.projectType}`);
    console.log(`     Mode: ${result.mode}`);
    console.log(`     Language: ${result.language}`);
    console.log(`     Files created: ${result.filesCopied.length}`);
    for (const f of result.filesCopied) {
      console.log(`       - ${f}`);
    }
    if (result.gitignore) {
      if (result.gitignore.removed) {
        console.log('     Git: ContextPocket/ removed from .gitignore (will be committed — sync across machines via git)');
      } else if (result.gitignore.absent) {
        console.log('     Git: ContextPocket/ not ignored (will be committed)');
      } else {
        console.log('     Git: ContextPocket/ added to .gitignore (project-local)');
      }
    }

    // 初始化里"没做成但不致命"的部分必须说出来，否则用户以为模板生成成功、内容本来如此
    if (result.warnings && result.warnings.length > 0) {
      console.log(colorize(`     ${result.warnings.length} warning(s):`, 'yellow'));
      for (const w of result.warnings) {
        console.log(colorize(`       ⚠ ${w}`, 'yellow'));
      }
    }

    // 注册到用户级 hub（best-effort，失败不影响 bootstrap）
    if (noHub) {
      console.log(colorize(`     Hub: skipped (--no-hub) during this bootstrap call — nothing was written to ${getHubFile()}`, 'dim'));
      console.log(colorize('     Register it later by running the same command without --no-hub', 'dim'));
    } else {
      try {
        const hubResult = registerProject(projectDir, {
          projectType: result.projectType,
          mode: result.mode,
          latestT: 0,
        });
        console.log(`     Hub: registered in ${getHubFile()}`);
        void hubResult;
      } catch (e) {
        // hub 不可用（只读 home 等）→ 静默跳过
      }
    }

    console.log('');
    console.log('  Next steps:');
    console.log(`     Working directory for these examples: ${projectDir}`);
    for (const step of firstUseSteps('context-pocket-quan')) {
      console.log(`     ${step}`);
    }
    console.log('     Replace the example text with what actually changed.');
    console.log('     3. Edit ContextPocket/readme.md with project info');
    console.log('     4. Run "context-pocket-quan verify" to check health');
    console.log('     5. Run "context-pocket-quan install-hook" to enable pre-commit checks');
    console.log('');
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

// ============================================================
// 命令：verify
// ============================================================

function cmdVerify(options) {
  const pocketDir = ensurePocket(options);
  const config = readConfig(pocketDir);
  const drift = !!options.drift;
  const lastN = intOption(options['drift-last-n'], 5);
  const result = verify(pocketDir, { drift, lastN });

  if (options.json) {
    emitJson(Object.assign({ ok: result.errorCount === 0, pocketDir }, result), result.errorCount > 0 ? 1 : 0);
  }

  console.log(formatVerifyResult(result, { quiet: options.quiet || config.quiet }));

  if (result.errorCount > 0) {
    process.exit(1);
  }
}

function cmdReview(options) {
  const pocketDir = ensurePocket(options);
  if (options.changeset && options.check) {
    throw new Error('--check cannot be combined with --changeset');
  }
  if (options.changeset) {
    const changeSetPath = path.resolve(String(options.changeset));
    const changeSet = JSON.parse(fs.readFileSync(changeSetPath, 'utf8'));
    const preview = previewChangeSet(pocketDir, changeSet);
    const approvedIds = String(options.approve || '').split(',').map((id) => id.trim()).filter(Boolean);
    if (options.apply && !preview.ready) {
      throw new Error(`ChangeSet cannot be applied: ${preview.problems.map((problem) => problem.message).join(' ')}`);
    }
    const applied = options.apply ? applyChangeSet(pocketDir, changeSet, approvedIds) : null;
    const result = {
      ok: options.apply ? true : preview.ready,
      changeSet: preview,
      applied,
    };
    if (options.json) {
      emitJson(result, result.ok ? 0 : 1);
      return;
    }
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exit(1);
    return;
  }
  const report = reviewMemory(pocketDir);
  let quality = null;
  if (options.check) {
    const changedFiles = options['diff-base']
      ? listDiffFiles(getProjectRoot(pocketDir), String(options['diff-base']))
      : null;
    if (changedFiles && changedFiles.status !== 'available') {
      throw new Error('--diff-base requires a Git repository');
    }
    quality = checkMemoryQuality(pocketDir, { changedFiles: changedFiles && changedFiles.files });
  }
  const limit = Math.max(1, Math.min(200, intOption(options.limit, 50)));
  const findings = report.findings.slice(0, limit);
  const result = Object.assign({}, report, {
    findings,
    omitted: Math.max(0, report.findings.length - findings.length),
    quality,
  });

  if (options.json) {
    emitJson(Object.assign({ ok: !quality || quality.ok }, result), quality && !quality.ok ? 1 : 0);
    return;
  }

  console.log('');
  console.log(colorize('  ContextPocket · Memory Review', 'bold'));
  console.log(`  ${report.summary.findings} finding(s) · ${report.summary.explicit} explicit · ${report.summary.suggestive} suggestive · ${report.summary.declared} declared`);
  if (quality) console.log(`  Quality gate: ${quality.ok ? 'PASS' : 'FAIL'} · ${quality.summary.blockers} blocking issue(s) · ${quality.summary.advisories} advisory signal(s)`);
  for (const finding of findings) {
    console.log(`  - ${finding.type} (${finding.certainty}) · ${finding.source}`);
    console.log(`    ${finding.message}`);
    if (finding.evidence) console.log(`    Evidence: ${finding.evidence}`);
  }
  if (result.omitted > 0) console.log(`  … ${result.omitted} more finding(s); increase --limit to show them.`);
  console.log('');
  if (quality && !quality.ok) process.exit(1);
}

// ============================================================
// 命令：sync（Git 漏记兜底）
// ============================================================

function cmdSync(options) {
  const pocketDir = ensurePocket(options);

  const auto = !!options.auto;
  const dryRun = !!options['dry-run'];
  const lastN = intOption(options['last-n'], 5);

  const result = syncPocket(pocketDir, { auto, dryRun, lastN });

  if (options.json) {
    // 退出码与人类模式一致：非 git 仓库是"跳过"而非失败
    const fatal = (result.skipped && result.isGit !== false) || (result.error && !result.filled);
    emitJson(Object.assign({ ok: !fatal }, result), fatal ? 1 : 0);
  }

  // 跳过场景（非 git / 缺 log.md / git 出错）
  if (result.skipped) {
    if (result.isGit === false) {
      console.log(colorize('\n  ℹ️  sync skipped:', 'cyan') + ' not a git repository');
      return;
    }
    if (result.reason && result.reason.startsWith('log.md missing')) {
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + result.reason);
      process.exit(1);
    }
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + (result.reason || 'sync failed'));
    process.exit(1);
  }

  // git 检测本身出错
  if (result.error && !result.filled) {
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + result.error);
    process.exit(1);
  }

  // 干净：无漏记
  if (result.clean) {
    if (options.quiet) {
      console.log(`  ✅ no unrecorded changes (${result.changedCount} staged, all logged)`);
    } else {
      console.log('');
      console.log(colorize('  ✅ No unrecorded changes', 'green'));
      console.log(`     ${result.changedCount} staged file(s), all covered by recent T-blocks (T${result.latestT}).`);
      console.log('');
    }
    return;
  }

  const listFiles = (arr) => arr.map(c => {
    if (!c.mentionedIn || c.mentionedIn.length === 0) return `     ${c.path}`;
    const where = c.mentionedIn.map(m => `T${m.tId}/${m.section}`).join(', ');
    return `     ${c.path}${colorize(`  ← only mentioned in ${where}, never in Action`, 'dim')}`;
  }).join('\n');

  // 弱证据的用处就在这里：这些文件不是"完全没记录"，而是"记录没写在 Action 里"，
  // 正确的修法是把它们补进那一轮，而不是留一个只有 [auto] 免责声明的块。
  const mentionHint = () => {
    if (!result.mentionedOnly || result.mentionedOnly.length === 0) return;
    const ids = [...new Set(result.unrecorded
      .filter(c => c.mentionedIn)
      .map(c => c.mentionedIn[0].tId))];
    console.log('');
    console.log(colorize(`  ℹ️  ${result.mentionedOnly.length} of them already appear in another section of a recent T-block.`, 'cyan'));
    console.log(`     If you really changed them, prefer ${colorize(`context-pocket-quan log amend T${ids[0]} --action "..."`, 'bold')}`);
    console.log(`     over an [auto] block — the turn exists, only its Action section is incomplete.`);
  };

  if (result.dryRun) {
    console.log('');
    console.log(colorize('  📋 sync plan (dry-run):', 'bold'));
    console.log(`     ${result.unrecorded.length} staged file(s) not recorded in recent T-blocks:`);
    console.log(listFiles(result.unrecorded));
    mentionHint();
    console.log(`     Would auto-record T${result.nextT} with tag [auto]`);
    console.log('');
    console.log(colorize('  (dry-run: no files were modified)', 'dim'));
    console.log('');
    return;
  }

  if (result.auto && result.filled) {
    console.log('');
    console.log(colorize('  ✅ Auto-recorded unlogged changes', 'green'));
    console.log(`     Added T${result.tId} [auto] covering ${result.unrecorded.length} staged file(s):`);
    console.log(listFiles(result.unrecorded));
    mentionHint();
    console.log('');
    console.log(colorize('  Review the auto T-block and expand with real details if needed.', 'dim'));
    console.log('');
    return;
  }

  // 默认（report-only）：提示漏记，不写入
  console.log('');
  console.log(colorize('  ⚠️  Unrecorded staged changes detected', 'yellow'));
  console.log(`     ${result.unrecorded.length} staged file(s) not covered by recent T-blocks (T${result.latestT}):`);
  console.log(listFiles(result.unrecorded));
  mentionHint();
  console.log('');
  console.log('     Run "context-pocket-quan sync --auto" to auto-record them,');
  console.log('     or record manually before committing. (Use --quiet to stay silent.)');
  console.log('');
}

// ============================================================
// 命令：status
// ============================================================

function cmdStatus(options) {
  const pocketDir = ensurePocket(options);
  const config = readConfig(pocketDir);
  const data = parseAll(pocketDir);

  if (options.json) {
    const { log, requirements, decisions, state, preferences, absolute, index } = data;
    // 与 formatStatus 同规则：模板占位符不算内容，否则空项目看起来"有下一步"
    const nextSteps = stripPlaceholders(state.nextSteps);
    const pitfalls = stripPlaceholders(state.pitfalls);
    emitJson({
      ok: true,
      pocketDir,
      latestT: log.latestT,
      date: index.date || null,
      mode: config.mode,
      language: config.language,
      tBlocks: log.blocks.length,
      logLines: log.lineCount,
      archiveAt: Number.isFinite(Number(config.archive_at)) ? Number(config.archive_at) : null,
      hasArchive: !!index.hasArchive,
      requirements: {
        open: requirements.openCount,
        done: requirements.doneCount,
        cancelled: requirements.cancelledCount,
        uncertain: requirements.uncertainCount,
        items: requirements.items,
      },
      decisions: { count: decisions.count, adrs: decisions.adrs },
      absolute: { count: absolute.count, entries: absolute.entries },
      preferences: { count: preferences.count, items: preferences.items },
      nextSteps,
      pitfalls,
      summary: stripPlaceholders(state.summary),
    });
  }

  console.log(formatStatus(data, config));
}

// ============================================================
// 命令：recall
// ============================================================

/**
 * 时间窗口的人类可读说明。search 与 recall 的窗口模式共用：
 * 四个旗标的措辞、T 号/日期两组的拼接顺序只有一份，不然两个命令
 * 迟早会各自"优化"出不一样的说法。
 */
function timeWindowLabel(sinceT, untilT, fromDate, toDate) {
  const parts = [];
  if (sinceT !== null || untilT !== null) {
    parts.push(
      'T号: ' +
      (sinceT !== null ? `>= T${sinceT}` : '') +
      (sinceT !== null && untilT !== null ? ' 且 ' : '') +
      (untilT !== null ? `<= T${untilT}` : '')
    );
  }
  if (fromDate !== null || toDate !== null) {
    parts.push(
      '日期: ' +
      (fromDate !== null ? `>= ${fromDate}` : '') +
      (fromDate !== null && toDate !== null ? ' 且 ' : '') +
      (toDate !== null ? `<= ${toDate}` : '')
    );
  }
  return parts.join(' · ');
}

/** 窗口模式：列一段时间线，而不是某一轮的全文 */
function printRecallWindow(options, pocketDir, w) {
  const out = recallWindow(pocketDir, {
    sinceT: w.sinceT,
    untilT: w.untilT,
    fromDate: w.fromDate,
    toDate: w.toDate,
    limit: options.limit,
    offset: options.offset,
  });

  if (options.json) {
    emitJson({
      ok: true,
      mode: 'window',
      sinceT: w.sinceT,
      untilT: w.untilT,
      fromDate: w.fromDate,
      toDate: w.toDate,
      count: out.turns.length,
      total: out.total,
      offset: out.offset,
      limit: out.limit,
      hasMore: out.hasMore,
      turns: out.turns,
    });
  }

  const label = timeWindowLabel(w.sinceT, w.untilT, w.fromDate, w.toDate);
  const shown = out.limit !== null && out.turns.length < out.total
    ? colorize(` · showing ${out.offset + 1}–${out.offset + out.turns.length}`, 'dim')
    : '';
  console.log('');
  console.log(colorize(`  Recall: ${out.total} turn${out.total === 1 ? '' : 's'}`, 'bold') +
    (label ? colorize('  ( ' + label + ' )', 'dim') : '') + shown);
  console.log('  ' + colorize('─'.repeat(40), 'dim'));

  if (out.turns.length === 0) {
    console.log('  (no turns in this window)');
  } else {
    for (const t of out.turns) {
      const tags = t.tags.length > 0 ? ' ' + t.tags.map(x => colorize(`[${x}]`, 'cyan')).join('') : '';
      const when = t.when ? describeWhen(t.when) : (t.session || 'no time recorded');
      const archived = t.archived ? colorize('  (archived)', 'dim') : '';
      console.log(`  ${colorize('T' + t.id, 'bold')}  ${colorize(when, 'dim')}${tags}  ${t.gist}${archived}`);
    }
  }
  if (out.hasMore) {
    console.log(colorize(`  … ${out.total - out.offset - out.turns.length} more — next page: --offset ${out.offset + out.turns.length}; all: --limit 0`, 'dim'));
  }
  console.log('');
}

function cmdRecall(options, positional) {
  const pocketDir = ensurePocket(options);
  const tIdStr = positional[0] || tIdOption(options);
  const withContext = !!options['with-context'];

  // 与 search 同一组窗口旗标：intOption / textOption 统一收，垃圾值回落成 null，
  // 让 filterByTime 按"没给过滤条件"处理（与 search 完全同一份判据）。
  const sinceT = intOption(options.since, 0) > 0 ? intOption(options.since, 0) : null;
  const untilT = intOption(options.until, 0) > 0 ? intOption(options.until, 0) : null;
  const fromDate = textOption(options, 'from') || null;
  const toDate = textOption(options, 'to') || null;
  const hasWindow = sinceT !== null || untilT !== null || fromDate !== null || toDate !== null;

  // 两种形态互斥：同时给 T 号和窗口，静默丢掉窗口就是"选项被正常解析、命令悄悄无视"
  // ——本项目反复踩过的坑，所以这里明确报错。
  if (tIdStr && hasWindow) {
    failJson(options, 'recall: a T-id and a time window cannot be used together. Use either recall <T-id> or recall --since/--until/--from/--to.');
    console.error(colorize('\n  ❌ Error:', 'red') + ' A T-id and a time window cannot be used together.');
    console.error('     Use either `context-pocket-quan recall <T-id>` or `context-pocket-quan recall --since <T> --until <T>`.\n');
    process.exit(1);
  }

  if (!tIdStr && !hasWindow) {
    // 保留 "T-id is required" 这句老实话：已有调用方（与回归锁）认得它，
    // 后半句与下面两行再教会窗口用法。
    failJson(options, 'T-id is required. Usage: context-pocket-quan recall <T-id>, or a time window: recall --since <T> --until <T> --from <YYYY-MM-DD> --to <YYYY-MM-DD>');
    console.error(colorize('\n  ❌ Error:', 'red') + ' T-id is required (or a time window)');
    console.error('     Show one turn:  context-pocket-quan recall <T-id>  (or --t-id <n>)');
    console.error('     List a window:  context-pocket-quan recall --since <T> --until <T>');
    console.error('                     context-pocket-quan recall --from <YYYY-MM-DD> --to <YYYY-MM-DD>\n');
    process.exit(1);
  }

  // --with-context 只对单轮形态有意义：窗口模式列的是一串轮次，没有「这一轮的
  // 入向上下文」。静默忽略旗标就是本项目反复踩过的「选项被解析却被无视」。
  if (!tIdStr && withContext) {
    failJson(options, 'recall: --with-context applies to a single T-id, not to a window listing.');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --with-context needs a single T-id.');
    console.error('     Use `context-pocket-quan recall <T-id> --with-context`, or drop the flag for a window.\n');
    process.exit(1);
  }

  // --rank 只是入向上下文的排序方式；没有 --with-context 就没有可排的东西，
  // 明确报错而不是静默丢旗标（同 --with-context 与窗口的互斥处理）。
  if (options.rank === 'bm25') {
    failJson(options, 'recall: --rank bm25 is a search option; recall has no result list to rank.');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --rank bm25 only applies to search.\n');
    process.exit(1);
  }
  if (options.rank && !withContext) {
    failJson(options, 'recall: --rank orders --with-context output; pass --with-context too.');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --rank needs --with-context.');
    console.error('     Use `context-pocket-quan recall <T-id> --with-context --rank`.');
    console.error('     For search-result ranking use `search <kw> --rank bm25`.\n');
    process.exit(1);
  }

  if (!tIdStr) {
    printRecallWindow(options, pocketDir, { sinceT, untilT, fromDate, toDate });
    return;
  }

  const tId = toTId(tIdStr);
  if (Number.isNaN(tId)) {
    failJson(options, 'Invalid T-id: ' + tIdStr);
    console.error(colorize('\n  ❌ Error:', 'red') + ' Invalid T-id: ' + tIdStr);
    process.exit(1);
  }

  const result = recall(pocketDir, tId);
  if (!result) {
    failJson(options, 'T' + tId + ' not found');
    console.error(colorize('\n  ❌ Error:', 'red') + ` T${tId} not found\n`);
    process.exit(1);
  }

  // 图是只读派生的：不给旗标时输出逐字不变（回归锁盯着这一点）
  const context = withContext ? buildContext(pocketDir, tId, { rank: !!options.rank }) : null;
  if (options.json) emitJson(context ? { ok: true, t: result, context } : { ok: true, t: result });

  console.log('');
  console.log(colorize(`  T${result.id} · ${result.gist}`, 'bold'));
  if (result.tags && result.tags.length > 0) {
    console.log('  ' + result.tags.map(t => colorize(`[${t}]`, 'cyan')).join(' '));
  }
  if (result.session) {
    console.log(colorize(`  Session: ${result.session}`, 'dim'));
  }
  if (result.when) {
    // v2 的块才有；kind 之间的差别（记下的时刻 / 只有天 / 用户原话）直接显示给读者
    console.log(colorize(`  When:    ${describeWhen(result.when)}`, 'dim'));
  }
  if (result.archived) {
    console.log(colorize('  (archived in log-archive.md)', 'dim'));
  }
  console.log('  ' + colorize('─'.repeat(40), 'dim'));

  if (result.rawText) {
    // 输出原始内容，去掉第一行标题
    const lines = result.rawText.split('\n');
    for (let i = 1; i < lines.length; i++) {
      console.log('  ' + lines[i]);
    }
  } else {
    // 从解析的数据构建输出
    for (const [section, items] of Object.entries(result.sections)) {
      console.log(`  ### ${section}`);
      for (const item of items) {
        console.log(`  - ${item}`);
      }
      console.log('');
    }
  }

  if (context) {
    console.log('  ' + colorize('─'.repeat(40), 'dim'));
    console.log(colorize('  Inbound context (derived, read-only)', 'bold'));
    for (const line of formatContextLines(context)) {
      console.log('  ' + line);
    }
  }
  console.log('');
}

// ============================================================
// 命令：diff
// ============================================================

function cmdDiff(options, positional) {
  const pocketDir = ensurePocket(options);
  // 位置参数是首选写法；两个号也可以按 MCP 的 tA / tB 写成 --t-a / --t-b
  const tIdPair = tIdPairOption(options);
  const tAStr = positional[0] || tIdPair.tA;
  const tBStr = positional[1] || tIdPair.tB;

  if (!tAStr || !tBStr) {
    failJson(options, 'Two T-ids are required. Usage: context-pocket-quan diff <T-a> <T-b> (or --t-a <n> --t-b <n>)');
    console.error(colorize('\n  ❌ Error:', 'red') + ' Two T-ids are required');
    console.error('     Usage: context-pocket-quan diff <T-a> <T-b>  (or --t-a <n> --t-b <n>)\n');
    process.exit(1);
  }

  const tA = toTId(tAStr);
  const tB = toTId(tBStr);

  if (Number.isNaN(tA) || Number.isNaN(tB)) {
    failJson(options, 'Invalid T-id: ' + (Number.isNaN(tA) ? tAStr : tBStr));
    console.error(colorize('\n  ❌ Error:', 'red') + ' Invalid T-id: ' + (Number.isNaN(tA) ? tAStr : tBStr));
    process.exit(1);
  }

  try {
    const result = diff(pocketDir, tA, tB);

    if (options.json) emitJson(Object.assign({ ok: true }, result));

    console.log('');
    console.log(colorize(`  Diff: T${result.tA} → T${result.tB}`, 'bold'));
    console.log(colorize(`  ${result.gistA} → ${result.gistB}`, 'dim'));
    console.log('  ' + colorize('─'.repeat(40), 'dim'));

    // 需求变化
    console.log(`  ${colorize('📋 Requirements:', 'bold')}`);
    if (result.requirements.added.length === 0 &&
        result.requirements.completed.length === 0 &&
        result.requirements.cancelled.length === 0) {
      console.log('     (no changes)');
    } else {
      for (const r of result.requirements.added) {
        console.log(`     ${colorize('+', 'green')} R${r.id}: ${r.text} (opened T${r.openedAt})`);
      }
      for (const r of result.requirements.completed) {
        console.log(`     ${colorize('✓', 'green')} R${r.id}: ${r.text} (completed T${r.completedAt})`);
      }
      for (const r of result.requirements.cancelled) {
        console.log(`     ${colorize('✗', 'red')} R${r.id}: ${r.text} (cancelled T${r.cancelledAt})`);
      }
    }
    console.log('');

    // 决策变化
    console.log(`  ${colorize('🧠 Decisions:', 'bold')}`);
    if (result.decisions.added.length === 0) {
      console.log('     (no new ADRs)');
    } else {
      for (const adr of result.decisions.added) {
        console.log(`     ${colorize('+', 'green')} ADR-${adr.id}: ${adr.title} (T${adr.createdAt})`);
      }
    }
    console.log('');

    // 文件变化
    console.log(`  ${colorize('📁 Files:', 'bold')}`);
    if (result.files.added.length === 0 &&
        result.files.removed.length === 0 &&
        result.files.modified.length === 0) {
      console.log('     (no file changes detected)');
    } else {
      for (const f of result.files.added) {
        console.log(`     ${colorize('+', 'green')} ${f}`);
      }
      for (const f of result.files.removed) {
        console.log(`     ${colorize('-', 'red')} ${f}`);
      }
      for (const f of result.files.modified) {
        console.log(`     ${colorize('~', 'yellow')} ${f}`);
      }
    }
    console.log('');
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

// ============================================================
// 命令：search
// ============================================================

function cmdSearch(options, positional) {
  const pocketDir = ensurePocket(options);
  const keyword = positional[0] || (typeof options.keyword === 'string' ? options.keyword : undefined);

  if (!keyword) {
    failJson(options, 'keyword is required. Usage: context-pocket-quan search <keyword>');
    console.error(colorize('\n  ❌ Error:', 'red') + ' keyword is required');
    console.error('     Usage: context-pocket-quan search <keyword>\n');
    process.exit(1);
  }

  const graphOptions = graphQueryOptions(options.expand, options['as-of']);
  if (graphOptions.error) {
    failJson(options, 'search: ' + graphOptions.error);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + graphOptions.error);
    process.exit(1);
  }

  let rankMode;
  try {
    rankMode = resolveRankMode(options.rank);
  } catch (e) {
    failJson(options, 'search: ' + e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    process.exit(1);
  }
  if (rankMode === 'graph' && graphOptions.depth === 0) {
    failJson(options, 'search: --rank orders --expand graph context; pass --expand too.');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --rank needs --expand.');
    console.error('     Use `context-pocket-quan search <kw> --expand <n> --rank`.');
    console.error('     For search-result ranking use `--rank bm25`.\n');
    process.exit(1);
  }

  // 4 个过滤旗标：两两等价（T 号窗口 / 日期窗口）。值选项由 intOption/textOption 统一收，
  // 垃圾值（非数字 / 空字符串）一律回落成 null，让 filterByTime 按"没给过滤条件"处理。
  // 注意：textOption(obj, ...keys) —— 第一个参数是 options 对象，后面是键名
  const sinceT = intOption(options.since, 0) > 0 ? intOption(options.since, 0) : null;
  const untilT = intOption(options.until, 0) > 0 ? intOption(options.until, 0) : null;
  const fromDate = textOption(options, 'from') || null;
  const toDate = textOption(options, 'to') || null;
  const types = textOption(options, 'type') || null;

  // 优先走倒排索引（历史增长后依然即时）。缓存缺失 / 坏 JSON / INDEX_VERSION 对不上 / 签名过期
  // 都是当场重建然后继续走索引，只有连重建都做不成（只读盘、索引路径被别的东西占住）才真的
  // viaIndex:false 去扫 Markdown；--no-index 是显式声明"这一次不信缓存"。
  // 两条路径的匹配与排序是同一份实现，所以 --limit / --offset 与走哪条无关。
  const { results, total, hasMore, offset, limit, viaIndex } = searchAny(pocketDir, keyword, {
    useIndex: !options['no-index'],
    limit: options.limit,
    offset: options.offset,
    sinceT,
    untilT,
    fromDate,
    toDate,
    types,
    rank: rankMode === 'bm25' ? 'bm25' : undefined,
  });
  const graphContext = graphOptions.depth > 0
    ? expandGraph(
      readGraph(pocketDir).graph,
      searchNodeIds(results),
      graphOptions.depth,
      { asOf: graphOptions.asOf, exclude: searchNodeIds(results), rank: rankMode === 'graph' }
    )
    : null;

  if (options.json) {
    emitJson({
      ok: true,
      keyword,
      sinceT,
      untilT,
      fromDate,
      toDate,
      ...(types ? { types } : {}),
      count: results.length,
      total,
      offset,
      limit,
      hasMore,
      viaIndex,
      ...(rankMode !== 'default' ? { rank: rankMode } : {}),
      results,
      ...(graphContext ? { graphContext } : {}),
    });
  }

  // 时间窗口说明（人类输出头部）：措辞与 recall 的窗口模式共用一份
  const label = timeWindowLabel(sinceT, untilT, fromDate, toDate);
  const rankLabel = rankMode === 'bm25' ? ' · rank bm25' : '';

  console.log('');
  console.log(colorize(`  Search: "${keyword}"`, 'bold') + (label ? colorize('  ( ' + label + ' )', 'dim') : '') + colorize(rankLabel, 'dim'));
  const shown = limit !== null && results.length < total
    ? colorize(` · showing ${offset + 1}–${offset + results.length}`, 'dim')
    : '';
  console.log(`  ${total} match${total !== 1 ? 'es' : ''} found${shown}`);
  console.log('  ' + colorize('─'.repeat(40), 'dim'));

  if (results.length === 0) {
    console.log('  (no matches)');
  } else {
    for (const r of results) {
      for (const line of formatSearchHitLines(r)) console.log(line);
    }
  }

  // 截断必须可见：否则用户以为"就这些"，而真实总数在 total 里
  if (hasMore) {
    console.log('  ' + colorize(`  ↳ ${total - offset - results.length} more — next page: --offset ${offset + results.length}`, 'dim'));
    console.log('  ' + colorize('    all of them: --limit 0', 'dim'));
  }
  if (graphContext) {
    console.log(colorize(`  Graph context (up to ${graphContext.depth} hops${graphContext.asOf === null ? '' : ` as of T${graphContext.asOf}`})`, 'bold'));
    for (const line of formatExpansionLines(graphContext)) console.log('  ' + line);
  }
  console.log('');
}

// ============================================================
// 命令：pack — 任务相关的只读上下文包
// ============================================================

function cmdPack(options, positional) {
  const pocketDir = ensurePocket(options);
  const task = textOption(options, 'task') || positional.join(' ').trim();

  // Context Compiler 模式：显式 --compile / --layout 才走，默认 pack 一字不变。
  if (options.compile || options.layout || options['layout-plan-only']) {
    cmdPackCompile(options, pocketDir, task);
    return;
  }

  // 契约模式：显式 --contract 才走这条路，默认 pack 的行为与返回 schema 一字不变。
  if (options.contract) {
    cmdPackContract(options, pocketDir, task);
    return;
  }

  // Capsule 模式：同样显式启用（--capsule），默认 pack 一字不变。
  if (options.capsule) {
    cmdPackCapsule(options, pocketDir, task);
    return;
  }

  let pack;
  try {
    const workingTree = options['no-diff']
      ? { status: 'disabled', files: [] }
      : listChangedFiles(getProjectRoot(pocketDir));
    pack = buildContextPack(pocketDir, task, {
      maxItems: options.limit,
      maxChars: options['max-chars'],
      maxTokens: options['max-tokens'],
      expand: options.expand,
      trust: !!options.trust,
      audit: !!options.audit,
      semantic: !!options.semantic,
      useIndex: !options['no-index'],
      changedFiles: workingTree.files,
      workingTree,
    });
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }

  if (options.json) {
    emitJson(Object.assign({ ok: true }, pack));
    return;
  }
  console.log('');
  console.log(pack.text);
  console.log(`\n${pack.included + pack.changedFileItems} direct item(s) · ${pack.relatedIncluded} related · ${pack.omitted} omitted · ${pack.budget.used}/${pack.budget.max} Unicode code points`);
  if (pack.retrieval.mode === 'hybrid') {
    console.log(`Retrieval: BM25 + semantic (${pack.retrieval.provider}; ${pack.retrieval.semanticCandidates} semantic candidate(s))`);
  }
  if (pack.budget.maxTokens !== null) {
    console.log(`Estimated tokens: ${pack.budget.estimatedTokens}/${pack.budget.maxTokens} (provider-neutral heuristic)`);
  }
  console.log('');
}

/**
 * 契约模式的实现（pack --contract 与 preflight 共用同一底层函数）。
 *
 * 只读：不刷新索引、不写图缓存。唯一的写入是用户显式给的 --out。
 */
function cmdPackContract(options, pocketDir, task) {
  let contract;
  try {
    contract = buildContract(pocketDir, task, {
      maxChars: options['max-chars'],
      maxItems: options.limit,
      hardBudgetRatio: options['hard-budget-ratio'],
    });
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }

  let outPath = null;
  if (options.out && options.out !== true) {
    outPath = path.resolve(String(options.out));
    try {
      fs.writeFileSync(outPath, contract.text, 'utf-8');
    } catch (e) {
      failJson(options, 'cannot write ' + outPath + ': ' + e.message);
      console.error(colorize('\n  ❌ Error:', 'red') + ' cannot write ' + outPath);
      console.error('');
      process.exit(1);
    }
  }

  if (options.json) {
    emitJson(Object.assign({ ok: true }, contract, { out: outPath }));
    return;
  }

  console.log('');
  console.log(contract.body);
  console.log(`Verdict: ${contract.verdict}` +
    (contract.reasonCodes.length > 0 ? ` · ${contract.reasonCodes.join(', ')}` : ''));
  console.log(`Budget: hard ${contract.budget.hardUsed}/${contract.budget.hardCap}` +
    ` · background ${contract.budget.backgroundUsed}/${contract.budget.backgroundCap}` +
    ` · total ${contract.budget.totalUsed}/${contract.budget.max} Unicode code points`);
  if (contract.omittedConstraintIds.length > 0) {
    console.log(`⚠ ${contract.omittedConstraintIds.length} hard constraint(s) omitted: ` +
      contract.omittedConstraintIds.join(', '));
  }
  if (outPath) console.log(`Wrote ${outPath}`);
  console.log('');
}

/**
 * Capsule 模式的实现（pack --capsule）。
 *
 * 与 contract 模式的区别：Capsule 的预算按 `budget.bytes` / `budget.tokens` 双计，
 * 所以这里把 `--max-chars` 显式映射成**字节**上限（pack 的 maxChars 是 Unicode
 * code points）。UTF-8 下字节数恒 >= code points，映射只会更保守，不会放宽；
 * pack 自己的 maxChars 语义一个字都没改。
 *
 * 只读：不刷新索引、不写图缓存。唯一的写入是用户显式给的 --out。
 */
function cmdPackCapsule(options, pocketDir, task) {
  const fail = (message, code) => {
    if (options.json) emitJson({ ok: false, action: 'capsule', code: code || 'CAPSULE_ERROR', error: message }, 1);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + message + '\n');
    process.exit(1);
  };

  let capsule;
  try {
    capsule = buildCapsule(pocketDir, task, {
      maxBytes: options['max-chars'],
      maxTokens: options['max-tokens'],
      limit: options.limit,
      // shared 层不反向依赖 lib：背景证据由 CLI 注入。
      backgroundProvider: (dir, query, opts) => buildContextPack(dir, query, opts),
    });
  } catch (e) {
    fail(e.message, e.code);
  }

  let outPath = null;
  if (options.out && options.out !== true) {
    outPath = path.resolve(String(options.out));
    try {
      fs.writeFileSync(outPath, JSON.stringify(capsule, null, 2) + '\n', 'utf-8');
    } catch (e) {
      fail('cannot write ' + outPath + ': ' + e.message, 'E_WRITE');
    }
  }

  if (options.json) {
    emitJson(Object.assign({ ok: true, action: 'capsule' }, capsule, { out: outPath }));
    return;
  }

  const blocks = ['hardConstraints', 'directEvidence', 'decisions', 'testsAndFiles', 'conflicts', 'gaps'];
  let bytes = 0;
  let tokens = 0;
  for (const block of blocks) {
    for (const item of capsule[block]) {
      const cost = item.cost || { bytes: Buffer.byteLength(String(item.path || item.what || item.text || ''), 'utf8'), tokens: 0 };
      bytes += cost.bytes;
      tokens += cost.tokens;
    }
  }

  console.log('');
  console.log(colorize('  Capsule', 'bold') + ' · ' + capsule.query.text);
  console.log(`  Snapshot: ${capsule.snapshot.sourceSnapshotHash}`);
  console.log(`  Graph root: ${capsule.snapshot.graphRoot}`);
  console.log(`  Budget: ${bytes}/${capsule.budget.bytes} bytes · ${tokens}/${capsule.budget.tokens} tokens (${capsule.budget.model})`);
  console.log(`  Complete: ${capsule.complete ? 'yes' : 'no'}` +
    ` · scanned ${capsule.planCounters.scanned} · visited ${capsule.planCounters.visited} · materialized ${capsule.planCounters.materialized}`);
  console.log('');
  const renderLine = (label, text, anchor) => {
    const where = anchor ? ` (${anchor.file}${anchor.block ? '#' + anchor.block : ''})` : '';
    console.log(`  [${label}] ${text}${where}`);
  };
  for (const item of capsule.hardConstraints) renderLine('hard', item.text, item.anchor);
  for (const item of capsule.directEvidence) renderLine('evidence', item.text, item.anchor);
  for (const item of capsule.decisions) renderLine('decision', item.text, item.anchor);
  for (const item of capsule.testsAndFiles) console.log(`  [file] ${item.path} (${item.basis})`);
  for (const item of capsule.conflicts) renderLine('conflict', item.text, item.anchor);
  for (const item of capsule.gaps) renderLine('gap', item.what, item.anchor);
  if (capsule.omissions.length > 0) {
    console.log('');
    console.log(`  ⚠ ${capsule.omissions.length} omission(s):`);
    for (const item of capsule.omissions) console.log(`    - ${item.what} (${item.reason})`);
  }
  if (outPath) console.log(`\n  Wrote ${outPath}`);
  console.log('');
}

// ============================================================
// 命令：pack --compile / frame — Context Compiler（4.0 M1）
// ============================================================

function framesDir(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'frames');
}

function saveFrameArtifact(pocketDir, result) {
  const dir = framesDir(pocketDir);
  fs.mkdirSync(dir, { recursive: true });
  const artifact = {
    schema: 'frame-artifact/v1',
    verdict: result.verdict,
    code: result.code,
    taskId: result.taskId,
    queryDigest: result.queryDigest,
    profile: result.profile,
    snapshot: result.snapshot,
    backend: result.backend,
    frame: result.frame,
    certificate: result.certificate,
    cir: result.cir,
    layout: result.layout,
    diagnostics: result.diagnostics,
    contextDigest: result.contextDigest,
  };
  const file = path.join(dir, result.frame.frameId + '.json');
  fs.writeFileSync(file, JSON.stringify(artifact, null, 2) + '\n', 'utf8');
  require('../lib/ledger-bundle').appendFrameEntry(pocketDir, {
    frameId: result.frame.frameId,
    taskId: result.taskId || null,
    contextDigest: result.contextDigest || null,
    verdict: result.verdict || null,
    code: result.code || null,
    profileId: result.profile && (result.profile.id || result.profile.profileId) || null,
    pages: Array.isArray(result.frame && result.frame.pages) ? result.frame.pages.length : 0,
    coverage: result.certificate && result.certificate.coverage ? result.certificate.coverage : null,
  });
  return file;
}

function resolveProfileOption(options) {
  if (options.profile === undefined) return undefined;
  const value = String(options.profile);
  if (value === 'default') return 'default';
  const resolved = path.resolve(process.cwd(), value);
  return fs.existsSync(resolved) ? resolved : value;
}

function cmdPackCompile(options, pocketDir, task) {
  const projectDir = getProjectRoot(pocketDir);
  let result;
  try {
    const workingTree = options['no-diff'] ? { files: [] } : listChangedFiles(projectDir);
    const changedFiles = workingTree && Array.isArray(workingTree.files) ? workingTree.files : [];
    result = contextCompiler.compile(pocketDir, task, {
      projectDir,
      profile: resolveProfileOption(options),
      backend: options.backend || 'frame',
      maxTokens: options['max-tokens'] === undefined ? undefined : Number(options['max-tokens']),
      layout: true,
      cache: !options['no-cache'],
      changedFiles,
      acceptGaps: toList(options['accept-gap']),
    });
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
  let saved = null;
  if (options.save) saved = saveFrameArtifact(pocketDir, result);
  const layoutOnly = !!options['layout-plan-only'];
  if (options.json) {
    const payload = layoutOnly
      ? { ok: true, action: 'layout-plan', verdict: result.verdict, code: result.code, frameId: result.frame.frameId, layout: result.layout }
      : Object.assign({ ok: true, action: 'compile' }, result, saved ? { saved } : {});
    emitJson(payload);
    return;
  }
  if (layoutOnly) {
    console.log(JSON.stringify(result.layout, null, 2));
    return;
  }
  console.log('');
  console.log(colorize('  Context Frame', 'bold') + ' · ' + result.verdict + ' (' + result.code + ')');
  console.log(`  Frame: ${result.frame.frameId} · digest ${result.frame.frameDigest}`);
  console.log(`  Certificate: ${result.certificate.certId} · coverage ${result.certificate.coverage.covered}/${result.certificate.coverage.total} (${result.certificate.verdict})`);
  console.log(`  Pages: ${result.frame.pages.length} · omissions: ${result.frame.omissions.length} · tokens: ${result.layout && result.layout.budget ? result.layout.budget.used : 'n/a'}`);
  if (result.diagnostics.length > 0) {
    for (const d of result.diagnostics) console.log(`  [${d.severity}] ${d.code} (${d.pass}): ${d.message}`);
  }
  if (saved) console.log(`  Saved: ${saved}`);
  console.log('');
}

function readFrameArtifact(pocketDir, idOrFile) {
  const direct = path.resolve(process.cwd(), idOrFile);
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) {
    return { file: direct, artifact: JSON.parse(fs.readFileSync(direct, 'utf8')) };
  }
  const id = String(idOrFile || '').replace(/\.json$/, '');
  const file = path.join(framesDir(pocketDir), id + '.json');
  if (!fs.existsSync(file)) {
    const error = new Error('FRAME_NOT_FOUND: ' + idOrFile);
    error.code = 'FRAME_NOT_FOUND';
    throw error;
  }
  return { file, artifact: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

function cmdFrame(options, sub, positional) {
  const pocketDir = ensurePocket(options);
  try {
    if (!sub || sub === 'list') {
      const dir = framesDir(pocketDir);
      const frames = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort().map((name) => {
          const artifact = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
          return {
            frameId: artifact.frame.frameId,
            taskId: artifact.taskId,
            verdict: artifact.verdict,
            code: artifact.code,
            cgl: artifact.frame.cgl,
            pages: artifact.frame.pages.length,
            coverage: artifact.certificate.coverage,
          };
        })
        : [];
      if (options.json) emitJson({ ok: true, action: 'frame-list', frames });
      else {
        console.log('');
        for (const item of frames) console.log(`  ${item.frameId} · ${item.verdict} · ${item.coverage.covered}/${item.coverage.total} · ${item.pages} page(s)`);
        if (frames.length === 0) console.log('  No frames saved yet (use pack --compile --save).');
        console.log('');
      }
      return;
    }
    if (sub === 'show') {
      const { artifact } = readFrameArtifact(pocketDir, positional[0] || options.id);
      if (options.json) emitJson({ ok: true, action: 'frame-show', artifact });
      else console.log(JSON.stringify(artifact.frame, null, 2));
      return;
    }
    if (sub === 'verify') {
      const { artifact } = readFrameArtifact(pocketDir, positional[0] || options.file || options.id);
      const level = options.level === undefined ? 1 : Number(options.level);
      const snapshot = level >= 2 ? memorySnapshot.createSnapshot(pocketDir, { projectDir: getProjectRoot(pocketDir) }) : undefined;
      const result = contextFrame.verifyFrame(artifact.frame, {
        level,
        snapshot,
        certificate: artifact.certificate,
      });
      if (options.json) emitJson(Object.assign({ ok: result.ok, action: 'frame-verify' }, result), result.ok ? 0 : 1);
      else console.log(JSON.stringify(result, null, 2));
      if (!result.ok) process.exitCode = 1;
      return;
    }
    if (sub === 'audit') {
      const { artifact } = readFrameArtifact(pocketDir, positional[0] || options.id);
      const obId = positional[1] || options.obligation;
      const result = contextFrame.auditFrame(artifact.frame, obId);
      if (options.json) emitJson(Object.assign({ ok: true, action: 'frame-audit' }, result));
      else console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (sub === 'certify') {
      const target = positional[0] || options.id;
      let artifact;
      if (target && (fs.existsSync(path.join(framesDir(pocketDir), String(target).replace(/\.json$/, '') + '.json'))
        || fs.existsSync(path.resolve(process.cwd(), target)))) {
        artifact = readFrameArtifact(pocketDir, target).artifact;
      } else {
        const task = textOption(options, 'task') || positional.join(' ').trim();
        if (!task) throw new Error('FRAME_NOT_FOUND: provide a frameId or a task');
        const projectDir = getProjectRoot(pocketDir);
        const compiled = contextCompiler.compile(pocketDir, task, {
          projectDir,
          profile: resolveProfileOption(options),
          backend: options.backend || 'frame',
          maxTokens: options['max-tokens'] === undefined ? undefined : Number(options['max-tokens']),
          layout: true,
          cache: !options['no-cache'],
          changedFiles: options['no-diff'] ? [] : ((listChangedFiles(projectDir) || {}).files || []),
          acceptGaps: toList(options['accept-gap']),
        });
        saveFrameArtifact(pocketDir, compiled);
        artifact = { frame: compiled.frame, certificate: compiled.certificate };
      }
      const verification = contextCover.verifyCertificate(artifact.certificate, { frame: artifact.frame });
      const payload = { ok: verification.ok, action: 'frame-certify', certificate: artifact.certificate, verification };
      if (options.json) emitJson(payload, verification.ok ? 0 : 1);
      else console.log(JSON.stringify(payload, null, 2));
      if (!verification.ok) process.exitCode = 1;
      return;
    }
    throw new Error('UNKNOWN_SUBCOMMAND: frame ' + sub);
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

function cmdSession(options, sub, positional) {
  const pocketDir = ensurePocket(options);
  const args = positional || [];
  const first = args[0];
  const taskId = options['task-id']
    || (/^task_[0-9a-f]{12}$/.test(String(first || '')) ? first : undefined);
  const from = options.from || (first && !/^task_[0-9a-f]{12}$/.test(String(first)) ? first : undefined);
  const profile = resolveProfileOption(options);
  try {
    let result;
    if (sub === 'checkpoint') {
      const goal = textOption(options, 'goal')
        || (!taskId && args.length ? args.join(' ') : undefined);
      const nextAction = textOption(options, 'next-action');
      result = sessionKernel.checkpoint(pocketDir, {
        projectDir: getProjectRoot(pocketDir),
        taskId,
        goal,
        profile,
        record: options.record === true,
        reason: textOption(options, 'reason'),
        actor: textOption(options, 'actor'),
        out: textOption(options, 'out'),
        nextActions: nextAction ? [{ id: 'N1', text: nextAction, anchor: 'state:next#1' }] : undefined,
      });
    } else if (sub === 'resume') {
      result = sessionKernel.resume(pocketDir, {
        projectDir: getProjectRoot(pocketDir),
        taskId,
        from,
        profile,
        record: options.record === true,
        actor: textOption(options, 'actor'),
        diff: options.diff === true,
      });
    } else if (sub === 'continuity') {
      result = sessionKernel.continuityCheck(pocketDir, {
        projectDir: getProjectRoot(pocketDir),
        taskId,
        from,
        profile,
        answers: textOption(options, 'answers'),
        modelName: textOption(options, 'model'),
        adapter: textOption(options, 'adapter'),
        callId: textOption(options, 'call-id'),
        issuedAt: textOption(options, 'issued-at'),
        issuer: textOption(options, 'issuer'),
        record: options.record === true,
      });
    } else if (sub === 'verify') {
      result = sessionKernel.verify(pocketDir, {
        projectDir: getProjectRoot(pocketDir),
        taskId,
        from,
      });
    } else if (sub === 'preflight') {
      result = sessionKernel.preflight(pocketDir, {
        projectDir: getProjectRoot(pocketDir),
        taskId,
        from,
      });
    } else if (sub === 'epistemic') {
      result = sessionKernel.epistemic(pocketDir, {
        projectDir: getProjectRoot(pocketDir),
        taskId,
        at: textOption(options, 'at'),
        subject: textOption(options, 'subject'),
      });
    } else {
      throw new Error('UNKNOWN_SUBCOMMAND: session ' + (sub || '(missing action)'));
    }
    if (options.json) emitJson(result, result.ok ? 0 : 1);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

function agentJsonOption(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'object') return value;
  const text = String(value).trim();
  if (!text) return undefined;
  try { return JSON.parse(text); } catch (e) { return text; }
}

function agentListOption(value) {
  if (value === undefined || value === null || value === true) return undefined;
  if (Array.isArray(value)) return value;
  return String(value).split(',').map((item) => item.trim()).filter(Boolean);
}

function agentCommonOptions(options) {
  return {
    keysDir: textOption(options, 'keys-dir'),
    now: textOption(options, 'now'),
    strict: options.strict === true,
  };
}

function agentDispatchOptions(options) {
  const scope = options.scope !== undefined ? agentJsonOption(options.scope) : undefined;
  const budget = options.budget !== undefined ? agentJsonOption(options.budget) : undefined;
  return Object.assign(agentCommonOptions(options), {
    agentId: textOption(options, 'agent') || textOption(options, 'agent-id'),
    role: textOption(options, 'role'),
    taskId: textOption(options, 'task-id') || textOption(options, 'task'),
    leaseId: textOption(options, 'lease-id') || textOption(options, 'lease'),
    parentCapId: textOption(options, 'parent-cap') || textOption(options, 'parent-cap-id'),
    ttlMinutes: options['ttl-minutes'] !== undefined ? Number(options['ttl-minutes']) : undefined,
    expiresAt: textOption(options, 'expires-at'),
    snapshotId: textOption(options, 'snapshot') || textOption(options, 'base-snapshot'),
    frameId: textOption(options, 'frame-id'),
    trustDomain: textOption(options, 'trust-domain'),
    displayName: textOption(options, 'display-name'),
    scope: scope && typeof scope === 'object' && !Array.isArray(scope) ? scope : undefined,
    budget: budget && typeof budget === 'object' && !Array.isArray(budget) ? budget : undefined,
    maxDepth: options['max-depth'] !== undefined ? Number(options['max-depth']) : undefined,
    subagentEdition: textOption(options, 'subagent-edition'),
  });
}

function agentCouncilMinutesOption(options, args) {
  const councilMinutes = councilMinutesLib;
  let raw;
  const file = textOption(options, 'minutes-file')
    || (args && args[0] && /\.json$/i.test(String(args[0])) && fs.existsSync(args[0]) ? args[0] : undefined);
  if (file) {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    raw = doc && doc.councilMinutes ? doc.councilMinutes : (doc && doc.minutes ? doc.minutes : doc);
  } else if (options['council-minutes'] !== undefined) {
    raw = agentJsonOption(options['council-minutes']);
    if (typeof raw === 'string' && fs.existsSync(raw)) {
      const doc = JSON.parse(fs.readFileSync(raw, 'utf8'));
      raw = doc && doc.councilMinutes ? doc.councilMinutes : doc;
    }
  }
  if (raw === undefined && options.topic !== undefined) {
    raw = {
      councilId: textOption(options, 'council-id'),
      topic: textOption(options, 'topic'),
      participants: agentListOption(options.participants) || [],
      statements: options.statements !== undefined ? agentJsonOption(options.statements) : [],
      conclusions: agentListOption(options.conclusions) || [],
    };
  }
  if (raw === undefined || raw === true || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'MISSING_COUNCIL_MINUTES', reason: 'council requires --council-minutes <json|file> or --minutes-file <json> (or --topic/--participants/...)' };
  }
  if (raw.digest !== undefined) {
    const errors = councilMinutes.validateCouncilMinutes(raw);
    return errors.length ? { ok: false, code: errors[0].code, reason: errors[0].message, errors } : { ok: true, minutes: raw };
  }
  return councilMinutes.createCouncilMinutes(raw);
}

/**
 * 命令：agent — 子智能体协作（4.0 M3 Concurrency Fabric）
 */
function cmdAgent(options, sub, positional) {
  const args = positional || [];
  const ledgerBundle = require('../lib/ledger-bundle');
  const auditVerifyTarget = sub === 'audit'
    ? (typeof options.verify === 'string' ? options.verify : (textOption(options, 'bundle') || (options.verify === true ? args[0] : undefined)))
    : undefined;
  if (sub === 'audit' && auditVerifyTarget !== undefined) {
    try {
      if (!auditVerifyTarget) throw Object.assign(new Error('bundle file is required'), { code: 'MISSING_FILE' });
      const baseDir = options.dir || process.cwd();
      const bundle = ledgerBundle.readBundleFile(path.resolve(baseDir, String(auditVerifyTarget)));
      let keyPin;
      if (options.key) keyPin = ledgerBundle.parseKeyPin(String(options.key));
      let checkpoint;
      if (options.checkpoint) {
        if (typeof options.checkpoint !== 'string') throw Object.assign(new Error('--checkpoint requires a file path'), { code: 'BAD_OPTION' });
        const doc = JSON.parse(fs.readFileSync(path.resolve(baseDir, options.checkpoint), 'utf8'));
        checkpoint = doc && doc.checkpoint ? doc.checkpoint : doc;
      }
      const result = ledgerBundle.verifyLedgerBundle(bundle, { key: keyPin, checkpoint });
      const payload = Object.assign({ action: 'audit-verify', offline: true }, result);
      const code = ledgerBundle.exitCodeFor(result);
      if (options.json) emitJson(payload, code);
      console.log(JSON.stringify(payload, null, 2));
      if (code) process.exitCode = code;
      return;
    } catch (e) {
      failJson(options, e.message);
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
      console.error('');
      process.exit(1);
    }
  }
  const pocketDir = ensurePocket(options);
  try {
    let result;
    if (sub === 'dispatch') {
      result = agentMerge.dispatch(pocketDir, agentDispatchOptions(options));
    } else if (sub === 'context') {
      result = agentMerge.context(pocketDir, Object.assign(agentCommonOptions(options), {
        agentId: textOption(options, 'agent') || textOption(options, 'agent-id') || args[0],
        capId: textOption(options, 'cap-id') || textOption(options, 'cap'),
        maxBytes: options['max-bytes'] !== undefined ? Number(options['max-bytes']) : undefined,
      }));
    } else if (sub === 'append') {
      const opFile = textOption(options, 'op-file');
      let op;
      if (opFile) op = JSON.parse(fs.readFileSync(opFile, 'utf8'));
      let value = options.value;
      if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch (e) { /* 纯文本值 */ }
      }
      result = agentMerge.append(pocketDir, Object.assign(agentCommonOptions(options), {
        agentId: textOption(options, 'agent') || textOption(options, 'agent-id'),
        capId: textOption(options, 'cap-id') || textOption(options, 'cap'),
        op,
        kind: textOption(options, 'kind') || args[0],
        target: textOption(options, 'target') || args[1],
        value,
        evidence: agentListOption(options.evidence),
        anchors: agentListOption(options.anchors),
        files: agentListOption(options.files),
        seenTags: agentListOption(options['seen-tags']),
        reason: textOption(options, 'reason'),
        recordedAt: textOption(options, 'recorded-at'),
      }));
    } else if (sub === 'result') {
      const file = textOption(options, 'result-file') || textOption(options, 'file');
      let doc;
      if (options.result !== undefined) {
        const parsed = agentJsonOption(options.result);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = parsed;
      }
      result = agentMerge.result(pocketDir, Object.assign(agentCommonOptions(options), {
        agentId: textOption(options, 'agent') || textOption(options, 'agent-id'),
        file,
        result: doc,
        resultId: textOption(options, 'result-id') || args[0],
      }));
    } else if (sub === 'merge') {
      result = agentMerge.merge(pocketDir, Object.assign(agentCommonOptions(options), {
        apply: options.apply === true,
        approve: options.approve === true,
        assumeConcurrent: options['assume-concurrent'] === true,
        checkpoint: options.checkpoint === true,
        noSign: options['no-sign'] === true,
        actor: textOption(options, 'actor'),
      }));
    } else if (sub === 'inbox') {
      result = agentMerge.inbox(pocketDir, {
        agentId: textOption(options, 'agent') || textOption(options, 'agent-id') || (args[0] && /^ag_/.test(String(args[0])) ? args[0] : undefined),
        capId: textOption(options, 'cap-id') || textOption(options, 'cap'),
        consistency: textOption(options, 'consistency'),
        k: options.k !== undefined && options.k !== true ? Number(options.k) : undefined,
      });
    } else if (sub === 'council') {
      const cm = agentCouncilMinutesOption(options, args);
      if (!cm.ok) {
        result = cm;
      } else {
        const appended = agentMerge.append(pocketDir, Object.assign(agentCommonOptions(options), {
          agentId: textOption(options, 'agent') || textOption(options, 'agent-id'),
          capId: textOption(options, 'cap-id') || textOption(options, 'cap'),
          kind: 'annotate',
          target: 'council:' + cm.minutes.councilId,
          value: { annotationId: cm.minutes.councilId, text: cm.minutes.topic, councilMinutes: cm.minutes },
          reason: textOption(options, 'reason'),
        }));
        result = appended.ok
          ? Object.assign({}, appended, { councilId: cm.minutes.councilId, councilDigest: cm.minutes.digest || null, proposalOnly: true })
          : appended;
      }
    } else if (sub === 'status') {
      result = agentMerge.status(pocketDir);
    } else if (sub === 'conflicts') {
      const resolve = textOption(options, 'resolve') || (args[0] && /^conflict:/.test(String(args[0])) ? args[0] : undefined);
      result = agentMerge.conflicts(pocketDir, Object.assign(agentCommonOptions(options), {
        all: options.all === true,
        resolve,
        resolution: textOption(options, 'resolution'),
        text: textOption(options, 'text'),
        actor: textOption(options, 'actor'),
        approve: options.approve === true,
      }));
    } else if (sub === 'audit') {
      if (options.export !== undefined && options.export !== false) {
        if (typeof options.export !== 'string' || !options.export.trim()) {
          throw new Error('--export requires an output file path (agent audit --export <file>)');
        }
        const exported = ledgerBundle.exportLedgerBundle(pocketDir, Object.assign(agentCommonOptions(options), {
          noSign: options['no-sign'] === true,
          actorId: textOption(options, 'actor'),
          out: options.export,
        }));
        result = Object.assign({ action: 'audit-export' }, exported);
      } else {
        result = agentMerge.audit(pocketDir, Object.assign({}, agentCommonOptions(options), { strict: options.strict === true }));
      }
    } else if (sub === 'cap') {
      const action = args[0] || textOption(options, 'action');
      if (action === 'issue') {
        result = agentMerge.capIssue(pocketDir, agentDispatchOptions(options));
      } else if (action === 'revoke') {
        result = agentMerge.capRevoke(pocketDir, Object.assign(agentCommonOptions(options), {
          capId: textOption(options, 'cap-id') || textOption(options, 'cap') || args[1],
          reason: textOption(options, 'reason'),
          actor: textOption(options, 'actor'),
          noSign: options['no-sign'] === true,
        }));
      } else if (action === 'list') {
        result = agentMerge.capList(pocketDir, agentCommonOptions(options));
      } else {
        throw new Error('UNKNOWN_SUBCOMMAND: agent cap ' + (action || '(missing action)'));
      }
    } else {
      throw new Error('UNKNOWN_SUBCOMMAND: agent ' + (sub || '(missing action)'));
    }
    if (options.json) emitJson(result, result.ok ? 0 : 1);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

/**
 * 命令：preflight — 开工前门禁（工作树 + 质量 + 契约，同一次采集）
 */
function cmdPreflight(options, positional) {
  const pocketDir = ensurePocket(options);
  const task = textOption(options, 'task') || positional.join(' ').trim();

  let report;
  try {
    report = buildPreflight(pocketDir, task, {
      maxChars: options['max-chars'],
      maxItems: options.limit,
      hardBudgetRatio: options['hard-budget-ratio'],
    });
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }

  if (options.json) {
    emitJson(Object.assign({ ok: true }, report));
    return;
  }

  const tree = report.workingTree;
  console.log('');
  console.log(colorize('  Preflight', 'bold'));
  console.log(`  Snapshot: ${report.snapshotId}`);
  console.log(`  Working tree: ${tree.status === 'available'
    ? `${tree.dirty ? 'dirty' : 'clean'} · ${tree.changedFiles.length} changed · ${tree.branch || '(detached)'}`
    : tree.status}`);
  console.log(`  Quality: ${report.quality.ok ? 'PASS' : 'FAIL'} · ${report.quality.summary.blockers} blocker(s) · ${report.quality.summary.advisories} advisory`);
  console.log(`  Verdict: ${colorize(report.verdict, report.verdict === 'GO' ? 'green' : report.verdict === 'STOP' ? 'red' : 'yellow')}` +
    (report.reasonCodes.length > 0 ? ` · ${report.reasonCodes.join(', ')}` : ''));
  console.log('');
  console.log(`  Hard constraints: ${report.contract.hardConstraints.length}` +
    (report.contract.omittedConstraintIds.length > 0
      ? ` (+${report.contract.omittedConstraintIds.length} omitted)`
      : ''));
  for (const item of report.contract.hardConstraints.slice(0, 10)) {
    console.log(`    - [${item.kind}] ${item.text} (${item.source})`);
  }
  if (report.contract.hardConstraints.length > 10) {
    console.log(`    … ${report.contract.hardConstraints.length - 10} more`);
  }
  console.log(`  Open questions: ${report.contract.openQuestions.length}`);
  for (const item of report.contract.openQuestions.slice(0, 5)) {
    console.log(`    - [${item.kind}] ${item.text} · ${item.reasonCode}`);
  }
  if (report.contract.openQuestions.length > 5) {
    console.log(`    … ${report.contract.openQuestions.length - 5} more`);
  }
  console.log('');
}

/**
 * 命令：contract verify <file.ctxpack.md> — 回执是否仍然成立
 *
 * 退出码：有效 0，失效 1（与 verify 的约定一致：门禁不通过就退非零）。
 */
function cmdContractVerify(options, positional) {
  const pocketDir = ensurePocket(options);
  const file = positional[0];
  if (!file) {
    failJson(options, 'contract verify requires a .ctxpack.md path');
    console.error(colorize('\n  ❌ Error:', 'red') + ' contract verify requires a .ctxpack.md path');
    console.error('     Usage: context-pocket-quan contract verify <file.ctxpack.md> [--json]\n');
    process.exit(1);
  }

  const result = verifyCtxpack(pocketDir, path.resolve(file), {
    projectDir: getProjectRoot(pocketDir),
  });

  if (options.json) {
    emitJson(Object.assign({ ok: result.ok }, result), result.ok ? 0 : 1);
  }

  console.log('');
  console.log(colorize('  Contract verify', 'bold'));
  console.log(`  File: ${file}`);
  console.log(`  Recorded verdict: ${result.recordedVerdict || '(unknown)'}`);
  console.log(`  Valid: ${result.valid ? 'YES' : 'NO'}`);
  if (result.error) console.log(`  Error: ${result.error}`);
  if (result.reasonCodes && result.reasonCodes.length > 0) {
    console.log(`  Reasons: ${result.reasonCodes.join(', ')}`);
  }
  if (result.drift) {
    if (result.drift.body) console.log('  Body changed after the receipt was issued.');
    if (result.drift.memory) console.log('  Memory sources changed since the receipt.');
    if (result.drift.git) console.log('  Git HEAD changed since the receipt.');
    for (const entry of result.drift.files || []) {
      console.log(`  In-scope file changed: ${entry.path}`);
    }
    if ((result.drift.outOfScope || []).length > 0) {
      console.log(`  Out-of-scope changes (reported, not invalidating): ${result.drift.outOfScope.join(', ')}`);
    }
  }
  console.log('');
  process.exit(result.ok ? 0 : 1);
}

// ============================================================
// 命令：why — 反向检索：哪些 T-block 提到这个文件
// ============================================================

function cmdWhy(options, positional) {
  const pocketDir = ensurePocket(options);
  // 同一个"文件路径"在 MCP 侧叫 filePath，CLI 侧历史上只认 --file：写成 --file-path 或 -f
  // 都会被 parseArgs 解析好再丢掉，然后谎报"你没传"。这里把三种写法收齐。
  const filePath = positional[0] || filePathOption(options);

  if (!filePath) {
    failJson(options, 'file path is required. Usage: context-pocket-quan why <file-path> [--limit <N>] (or --file-path <p>, aliases --file / -f)');
    console.error(colorize('\n  ❌ Error:', 'red') + ' file path is required');
    console.error('     Usage: context-pocket-quan why <file-path> [--limit <N>]');
    console.error('     (also accepted: --file-path <p>, --file <p>, -f <p> — same as MCP filePath)\n');
    console.error('     Example: context-pocket-quan why lib/parser.js\n');
    process.exit(1);
  }

  const graphOptions = graphQueryOptions(options.expand, options['as-of']);
  if (graphOptions.error) {
    failJson(options, 'why: ' + graphOptions.error);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + graphOptions.error);
    process.exit(1);
  }

  const limit = Math.max(1, intOption(options.limit, 10));
  if (options.rank === 'bm25') {
    failJson(options, 'why: --rank bm25 is a search option; why has no result list to rank.');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --rank bm25 only applies to search.\n');
    process.exit(1);
  }
  if (options.rank && graphOptions.depth === 0) {
    failJson(options, 'why: --rank orders --expand graph context; pass --expand too.');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --rank needs --expand.');
    console.error('     Use `context-pocket-quan why <file> --expand <n> --rank`.\n');
    process.exit(1);
  }
  const results = why(pocketDir, filePath, { limit });
  let graphContext = null;
  if (graphOptions.depth > 0) {
    const graph = readGraph(pocketDir).graph;
    const needle = filePath.toLowerCase().replace(/\\/g, '/');
    const seeds = graph.nodes
      .filter((node) => node.type === 'file' && node.id.slice(5).toLowerCase().includes(needle))
      .map((node) => node.id);
    graphContext = expandGraph(graph, seeds, graphOptions.depth, {
      asOf: graphOptions.asOf,
      exclude: results.map((result) => 'T' + result.id),
      rank: !!options.rank,
    });
  }

  if (options.json) {
    emitJson({
      ok: true,
      file: filePath,
      count: results.length,
      limit,
      results,
      ...(graphContext ? { graphContext } : {}),
    });
  }

  console.log('');
  console.log(colorize(`  Why: "${filePath}"`, 'bold'));
  const changedN = results.filter(r => r.evidence === 'changed').length;
  const mentionedN = results.length - changedN;
  console.log(
    `  ${results.length} T-block${results.length !== 1 ? 's' : ''} referenced this file` +
    (results.length > 0 ? colorize(` (${changedN} changed it, ${mentionedN} only mentioned it)`, 'dim') : '')
  );
  console.log('  ' + colorize('─'.repeat(40), 'dim'));

  if (results.length === 0) {
    console.log('  (no references found)');
  } else {
    for (const r of results) {
      const tagsStr = r.tags.length > 0
        ? ' ' + r.tags.map(t => colorize(`[${t}]`, 'cyan')).join('')
        : '';
      const badge = r.evidence === 'changed'
        ? colorize('[changed]', 'green')
        : colorize('[mentioned only]', 'yellow');
      console.log(`  ${colorize('T' + r.id, 'bold')} ${badge}${tagsStr} · ${r.gist}`);
      for (const ref of r.references.slice(0, 3)) {
        const snippet = ref.text.length > 60 ? ref.text.slice(0, 60) + '...' : ref.text;
        console.log(colorize(`     ↳ [${ref.section}] ${snippet}`, 'dim'));
      }
    }
    if (changedN === 0) {
      console.log('');
      console.log(colorize('  ⚠️  No T-block records changing this file — every hit above only mentions it', 'yellow'));
      console.log(colorize('     (in Attachments / Uncertain / Conflicts / Pitfalls …). Treat the "why" as unresolved.', 'dim'));
    }
  }
  if (graphContext) {
    console.log(colorize(`  Graph context (up to ${graphContext.depth} hops${graphContext.asOf === null ? '' : ` as of T${graphContext.asOf}`})`, 'bold'));
    for (const line of formatExpansionLines(graphContext)) console.log('  ' + line);
  }
  console.log('');
}

// ============================================================
// 命令：check-conflicts
// ============================================================

function cmdCheckConflicts(options) {
  const pocketDir = ensurePocket(options);
  const result = checkConflicts(pocketDir);

  if (options.json) {
    emitJson(Object.assign({ ok: result.criticalCount === 0 }, result), result.criticalCount > 0 ? 1 : 0);
  }

  console.log('');
  console.log(colorize('  ContextPocket · Conflict Scan', 'bold'));
  console.log('  ' + colorize('─'.repeat(40), 'dim'));
  console.log(`  ${colorize('🔴 critical:', 'red')} ${result.criticalCount}`);
  console.log(`  ${colorize('🟡 warning:', 'yellow')} ${result.warningCount}`);
  console.log(`  ${colorize('🔵 info:', 'cyan')} ${result.infoCount}`);
  console.log('');

  for (const cat of result.categories) {
    const hasCritical = cat.items.some(i => i.severity === 'critical');
    const hasWarning = cat.items.some(i => i.severity === 'warning');
    const icon = hasCritical ? '🔴' : hasWarning ? '🟡' : '🟢';

    console.log(`  ${icon} ${colorize(cat.name, 'bold')}`);
    for (const item of cat.items) {
      const sevIcon = item.severity === 'critical' ? '🔴'
        : item.severity === 'warning' ? '🟡' : '🔵';
      console.log(`     ${sevIcon} ${item.message}`);
      if (item.detail) {
        const detailLines = item.detail.split('\n');
        for (const dl of detailLines) {
          console.log(colorize(`        ${dl}`, 'dim'));
        }
      }
    }
    console.log('');
  }

  if (result.criticalCount > 0) {
    process.exit(1);
  }
}

// ============================================================
// 命令：graph — 派生关联图（查看 / rebuild / verify）
// ============================================================

// graph 认的边类型；--type 给别的值是用户拼错了，明确报错而不是静默过滤成空
const GRAPH_EDGE_TYPES = ['modifies', 'mentions', 'references', 'decided-in', 'supersedes', 'last-changed',
  'tagged', 'opened-in', 'completed-in', 'implements',
  'derived-from', 'covers', 'contradicts', 'duplicate-of'];

function cmdProof(options, sub, positional = []) {
  const proofPacket = require('../lib/proof-packet');
  const proofVerify = require('../lib/proof-verify');
  const proofImport = require('../lib/proof-import');
  const listOpt = (v) => Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);
  let action = sub || positional[0];
  let rest = sub ? positional.slice() : positional.slice(1);
  if (action === 'import' && rest[0] === 'promote') { action = 'promote'; rest = rest.slice(1); }
  const emit = (payload, code) => {
    if (options.json) emitJson(payload, code);
    else console.log(JSON.stringify(payload, null, 2));
    if (code) process.exitCode = code;
  };
  try {
    if (action === 'verify') {
      const file = options.file || rest[0];
      if (!file) return emit({ ok: false, action: 'proof-verify', error: 'file is required (.ctxproof or .ctxproof.md)' }, 1);
      const doc = proofPacket.readPacketFile(path.resolve(options.dir || process.cwd(), String(file)));
      let pin = null;
      try { pin = options.key ? proofPacket.parseKeyPin(String(options.key)) : null; }
      catch (e) { return emit({ ok: false, action: 'proof-verify', signed: false, trust: 'untrusted', okForTrust: false, errors: [{ code: 'BAD_KEY', message: e.message }] }, 1); }
      const result = proofVerify.verifyProofPacket(doc, { pin: pin || undefined });
      return emit(Object.assign({ action: 'proof-verify', status: proofPacket.PACKET_STATUS }, result), proofVerify.exitCodeFor(result));
    }
    const pocketDir = ensurePocket(options);
    if (action === 'export') {
      const graph = require('../lib/graph-store-bridge').loadGraph(pocketDir).graph;
      let privateKey = null;
      if (options['signing-key']) privateKey = require('../lib/actor').readKeyFile(String(options['signing-key'])).privateKey;
      const roots = options.root || options.roots || options.claim || rest[0];
      const budget = (options['max-nodes'] || options['max-edges'])
        ? { maxNodes: options['max-nodes'] ? Number(options['max-nodes']) : 200, maxEdges: options['max-edges'] ? Number(options['max-edges']) : 400 } : undefined;
      const built = proofPacket.buildProofPacket({
        graph,
        pocketDir,
        roots,
        maxHops: options['max-hops'] !== undefined ? Number(options['max-hops']) : undefined,
        budget,
        redactions: listOpt(options.redact).map((id) => ({ nodeId: id, reason: options['redact-reason'] || 'policy' })),
        redactReason: options['redact-reason'],
        loadPayload: true,
        frameFiles: listOpt(options.frames),
        sessionFiles: listOpt(options.sessions),
        receiptFiles: listOpt(options.receipts),
        canaries: listOpt(options.canaries),
        hideSourceRoot: options['hide-source-root'] === true,
        sign: options.sign === true,
        privateKey,
        keysDir: options['keys-dir'],
        actorId: options.actor,
        workspace: typeof options.workspace === 'string' ? options.workspace : undefined,
        issuerPockets: listOpt(options.pockets),
      });
      if (!built.ok) return emit(Object.assign({ action: 'proof-export' }, built), 1);
      if (options.out) {
        const outPath = path.resolve(options.out);
        fs.writeFileSync(outPath, built.text, 'utf8');
        return emit({ ok: true, action: 'proof-export', status: proofPacket.PACKET_STATUS, out: outPath, packetId: built.packetId, graphRoot: built.packet.graphRoot, nodeCount: built.packet.nodes.length, proofCount: built.packet.proofs.length, redactionCount: built.packet.redactions.length, signed: !!built.packet.signature, redactionReport: built.redactionReport }, 0);
      }
      if (options.json) return emit({ ok: true, action: 'proof-export', status: proofPacket.PACKET_STATUS, packetId: built.packetId, graphRoot: built.packet.graphRoot, nodeCount: built.packet.nodes.length, proofCount: built.packet.proofs.length, redactionCount: built.packet.redactions.length, signed: !!built.packet.signature, redactionReport: built.redactionReport, packet: built.packet, text: built.text }, 0);
      process.stdout.write(built.text);
      return;
    }
    if (action === 'import') {
      const file = options.file || rest[0];
      if (!file) return emit({ ok: false, action: 'proof-import', error: 'file is required' }, 1);
      let keyPin = null;
      if (options.key) keyPin = proofPacket.parseKeyPin(String(options.key));
      const res = proofImport.importProof(pocketDir, path.resolve(options.dir || process.cwd(), String(file)), { key: keyPin || undefined });
      const payload = res.ok
        ? { ok: true, action: 'proof-import', packetId: res.packetId, imported: res.imported, duplicate: res.duplicate, status: res.record.status, trust: res.trust, conflictCount: (res.conflicts || []).length, path: res.path }
        : Object.assign({ action: 'proof-import' }, res);
      return emit(payload, res.ok ? 0 : 1);
    }
    if (action === 'promote') {
      const packetId = rest[0] || options['packet-id'] || options.id;
      const approve = options.approve === true || options.approve === 'true';
      const res = proofImport.promoteImport(pocketDir, packetId, {
        approve, actor: options.actor, anchor: options.anchor || options.anchors,
      });
      return emit(Object.assign({ action: 'proof-promote' }, res), res.ok ? 0 : 1);
    }
    return emit({ ok: false, error: 'proof requires a subcommand: export | verify | import | promote' }, 1);
  } catch (e) {
    return emit({ ok: false, action: 'proof-' + (action || 'unknown'), code: e.code || 'PROOF_CLI_ERROR', error: e.message }, 1);
  }
}

function cmdGraph(options, sub, positional) {
  const pocketDir = ensurePocket(options);
  positional = positional || [];

  // ---- graph 4.0 M4：Evidence Fabric（全部挂在既有 graph 子命令下，不新增顶层命令）----
  if (sub === 'test-select') {
    const fabric = require('../lib/evidence-fabric');
    const base = options.base ||
      (typeof options.diff === 'string' ? options.diff : null) ||
      options['diff-base'] || positional[0] || 'HEAD';
    const result = fabric.handleGraphEvidenceAction('test-select', pocketDir, {
      base, head: options.head, maxHops: options['max-hops'], root: options.root,
    });
    if (options.json) emitJson(result, 0);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === 'evidence') {
    const fabric = require('../lib/evidence-fabric');
    const rawKind = positional[0] || (options.file || options.text ? 'ingest' : (options.list ? 'list' : null));
    const actionMap = { ingest: 'evidence-ingest', list: 'evidence-list', ls: 'evidence-list', drift: 'symbol-drift' };
    const action = actionMap[rawKind];
    if (!action) {
      const payload = { ok: false, action: 'evidence', code: 'USAGE', error: 'usage: context-pocket-quan graph evidence <ingest|list|drift> [--file <report>] [--format junit|tap|coverage] [--run <runId>] [--provider cp.symbols]' };
      if (options.json) emitJson(payload, 1);
      console.error(payload.error);
      process.exit(1);
    }
    const result = fabric.handleGraphEvidenceAction(action, pocketDir, Object.assign({}, options, {
      root: options.root,
      runId: options.run,
      sourceFile: options['source-file'] || options['source-path'],
      sourceHash: options['source-hash'],
      recordedAt: options['recorded-at'] || options.now,
      keyFile: options.key,
    }));
    if (options.json) emitJson(result, result.ok === false ? 1 : 0);
    console.log(JSON.stringify(result, null, 2));
    if (result.ok === false) process.exitCode = 1;
    return;
  }

  if (sub === 'projection') {
    const fabric = require('../lib/evidence-fabric');
    const projectRoot = fabric.resolveProjectRoot(pocketDir, options.root);
    const promise = fabric.projectSymbols(projectRoot, pocketDir, {
      jobs: options.jobs,
      providerId: typeof options.provider === 'string' ? options.provider : undefined,
      providerDir: options['provider-dir'],
      mode: options.parallel ? 'parallel' : undefined,
    });
    promise.then((result) => {
      if (options.json) process.stdout.write(JSON.stringify(result) + '\n');
      else console.log(JSON.stringify(result, null, 2));
      if (result.ok === false) process.exitCode = 1;
    }).catch((error) => {
      const payload = { ok: false, action: 'projection', code: error.code || 'E_PROVIDER_CRASH', error: error.message };
      process.stdout.write((options.json ? JSON.stringify(payload) : JSON.stringify(payload, null, 2)) + '\n');
      process.exitCode = 1;
    });
    return;
  }

  if (sub === 'show') {
    if (!positional[0]) { if (options.json) emitJson({ ok: false, error: 'node-id is required' }, 1); console.error('node-id is required'); process.exit(1); }
    const graph = require('../lib/graph-store-bridge').loadGraph(pocketDir).graph;
    const result = graphQuery.show(pocketDir, positional[0], { graph });
    if (options.json) emitJson(result, result.ok ? 0 : 1);
    if (!result.ok) { console.error(result.error); process.exit(1); }
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === 'path') {
    const graph = require('../lib/graph-store-bridge').loadGraph(pocketDir).graph;
    const result = graphQuery.path(pocketDir, positional[0], positional[1], { graph });
    if (options.json) emitJson(result, result.ok ? 0 : 1);
    if (!result.ok) { console.error(result.error); process.exit(1); }
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === 'impact') {
    const limits = {
      depth: options.depth,
      maxNodes: options['max-nodes'],
      maxVisited: options['max-visited'],
    };
    // --explain 走影响分析报告：分组 + 证据缺口 + 截断说明，
    // 默认仍是有界闭包（输出形状不变）。报告本身要 IR，仍走一次 snapshot；
    // 不要把 store 图塞进去，否则会多付一次全量派生。
    if (options.explain) {
      const report = graphQuery.impactReport(pocketDir, positional[0], limits);
      if (options.json) emitJson(report, report.ok ? 0 : 1);
      printImpactReport(report);
      return;
    }
    limits.graph = require('../lib/graph-store-bridge').loadGraph(pocketDir).graph;
    const result = graphQuery.impact(pocketDir, positional[0], limits);
    if (options.json) emitJson(result, result.ok ? 0 : 1);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === 'timeline') {
    const result = graphQuery.timeline(pocketDir, { scope: options.scope, asOf: options['as-of'] });
    if (options.json) emitJson(result, 0);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === 'diff') {
    const result = graphQuery.diffContract(positional[0], positional[1]);
    if (options.json) emitJson(result, result.ok ? 0 : 1);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === 'lint') {
    const graph = require('../lib/graph-store-bridge').loadGraph(pocketDir).graph;
    const result = graphQuery.lint(pocketDir, { graph });
    if (options.json) emitJson(result, result.counts.errors ? 1 : 0);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  // ---- graph relations：3.9 M3 文件关系（relation-source/v1，只读派生）----
  if (sub === 'relations') {
    const filters = {};
    if (options.type !== undefined) filters.type = String(options.type);
    if (options.status !== undefined) filters.status = String(options.status);
    if (options.basis !== undefined) filters.basis = String(options.basis);
    let result;
    try {
      result = deriveFileRelations(pocketDir, filters);
    } catch (error) {
      const code = error.code || 'INVALID_RELATION_FILTER';
      if (options.json) emitJson({ ok: false, action: 'relations', code, error: error.message }, 1);
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + error.message + '\n');
      process.exit(1);
    }
    result = Object.assign({ ok: true, action: 'relations' }, result);
    if (options.json) emitJson(result, 0);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  // ---- graph 3.10：生命周期漂移 / 证据传播 / 去重提案 / 不变量与最小核 / why-not ----
  if (sub === 'belief') {
    const loadingGraph = require('../lib/graph-store-bridge').loadGraph(pocketDir).graph;
    const beliefOptions = { graph: loadingGraph };
    if (options['max-independent'] !== undefined && options['max-independent'] !== true) {
      beliefOptions.maxIndependent = intOption(options['max-independent'], 3);
    }
    const result = Object.assign({ ok: true, action: 'belief' }, require('../lib/belief').beliefForPocket(pocketDir, beliefOptions));
    if (options.json) emitJson(result, 0);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === 'what-changed') {
    const failWC = (code, message) => {
      if (options.json) emitJson({ ok: false, action: 'what-changed', code, error: message }, 1);
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + message + '\n');
      process.exit(1);
    };
    if (!options.before || options.before === true || !options.after || options.after === true) {
      failWC('USAGE', 'graph what-changed needs --before <file.json> and --after <file.json>');
    }
    const readDoc = (file, label) => {
      try {
        const doc = JSON.parse(fs.readFileSync(path.resolve(String(file)), 'utf8'));
        if (!doc || typeof doc !== 'object' || Array.isArray(doc)) failWC('INVALID_' + label + '_FILE', label.toLowerCase() + ' must be a JSON object');
        return doc;
      } catch (error) {
        if (error && error.code && String(error.code).startsWith('INVALID_')) throw error;
        failWC('INVALID_' + label + '_FILE', 'cannot read ' + label.toLowerCase() + ' ' + file + ': ' + error.message);
      }
    };
    const beforeDoc = readDoc(options.before, 'BEFORE');
    const afterDoc = readDoc(options.after, 'AFTER');
    try {
      const result = require('../lib/capsule-diff').whatChanged(beforeDoc, afterDoc);
      const payload = Object.assign({ ok: true, action: 'what-changed' }, result);
      if (options.json) emitJson(payload, 0);
      console.log(JSON.stringify(payload, null, 2));
    } catch (error) {
      failWC(error.code || 'WHAT_CHANGED_FAILED', error.message);
    }
    return;
  }

  if (sub === 'drift') {
    if (options.shape) {
      const fabric = require('../lib/evidence-fabric');
      const payload = fabric.handleGraphEvidenceAction('symbol-drift', pocketDir, { since: options.since, root: options.root });
      if (options.json) emitJson(payload, payload.ok === false ? 1 : 0);
      console.log(JSON.stringify(payload, null, 2));
      if (payload.ok === false) process.exitCode = 1;
      return;
    }
    const driftOptions = {};
    if (options['as-of'] !== undefined && options['as-of'] !== true) driftOptions.asOf = String(options['as-of']);
    if (options.relations !== undefined && options.relations !== true) {
      let relationDoc;
      try {
        relationDoc = JSON.parse(fs.readFileSync(path.resolve(String(options.relations)), 'utf8'));
      } catch (error) {
        const payload = { ok: false, action: 'drift', code: 'INVALID_RELATIONS_FILE', error: error.message };
        if (options.json) emitJson(payload, 1);
        console.error(colorize('\n  ❌ Error:', 'red') + ' ' + error.message + '\n');
        process.exit(1);
      }
      const rawEntries = Array.isArray(relationDoc) ? relationDoc
        : (relationDoc && Array.isArray(relationDoc.entries) ? relationDoc.entries
          : (relationDoc && Array.isArray(relationDoc.relations) ? relationDoc.relations : null));
      if (!rawEntries) {
        const payload = { ok: false, action: 'drift', code: 'INVALID_RELATIONS_FILE', error: 'expected an array, { entries: [...] } or { relations: [...] }' };
        if (options.json) emitJson(payload, 1);
        console.error(colorize('\n  ❌ Error:', 'red') + ' INVALID_RELATIONS_FILE\n');
        process.exit(1);
      }
      driftOptions.relations = rawEntries.map((entry) => {
        if (!entry || typeof entry !== 'object') return entry;
        if (entry.stableEndpoints && typeof entry.stableEndpoints === 'object') {
          return {
            status: entry.status || entry.sourceStatus || null,
            from: entry.stableEndpoints.from && entry.stableEndpoints.from.nodeId ? entry.stableEndpoints.from.nodeId : null,
            to: entry.stableEndpoints.to && entry.stableEndpoints.to.nodeId ? entry.stableEndpoints.to.nodeId : null,
            reason: entry.staleReason || null,
          };
        }
        const endpoint = (value) => (value && typeof value === 'object' ? (value.nodeId || value.id || null) : value);
        return {
          status: entry.status || null,
          from: endpoint(entry.from),
          to: endpoint(entry.to),
          reason: entry.reason || entry.staleReason || null,
        };
      });
    }
    if (options.baseline !== undefined && options.baseline !== true) {
      let baselineDoc;
      try {
        baselineDoc = JSON.parse(fs.readFileSync(path.resolve(String(options.baseline)), 'utf8'));
      } catch (error) {
        const payload = { ok: false, action: 'drift', code: 'INVALID_BASELINE_FILE', error: error.message };
        if (options.json) emitJson(payload, 1);
        console.error(colorize('\n  ❌ Error:', 'red') + ' ' + error.message + '\n');
        process.exit(1);
      }
      driftOptions.baseline = baselineDoc;
    }
    const result = Object.assign({ ok: true, action: 'drift' }, require('../lib/memory-lifecycle').buildLifecycleView(pocketDir, driftOptions));
    if (options.json) emitJson(result, 0);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === 'dedupe') {
    const loadingGraph = require('../lib/graph-store-bridge').loadGraph(pocketDir).graph;
    const result = Object.assign({ ok: true, action: 'dedupe' }, require('../lib/dedupe').dedupeForPocket(pocketDir, { graph: loadingGraph }));
    if (options.json) emitJson(result, 0);
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === 'check') {
    const invariantCheck = require('../lib/invariant-check');
    const failCheck = (code, message) => {
      if (options.json) emitJson({ ok: false, action: 'check', code, error: message }, 1);
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + message + '\n');
      process.exit(1);
    };
    let invariants = invariantCheck.DEFAULT_INVARIANTS;
    let source = 'default';
    if (options.file !== undefined && options.file !== true) {
      try {
        const doc = JSON.parse(fs.readFileSync(path.resolve(String(options.file)), 'utf8'));
        invariants = Array.isArray(doc) ? doc : (doc && Array.isArray(doc.invariants) ? doc.invariants : null);
        source = path.resolve(String(options.file));
      } catch (error) {
        failCheck('INVALID_INVARIANTS_FILE', error.message);
      }
      if (!invariants) failCheck('INVALID_INVARIANTS_FILE', 'expected an array or { invariants: [...] }');
    }
    const loadingGraph = require('../lib/graph-store-bridge').loadGraph(pocketDir).graph;
    const checkOptions = { withCore: Boolean(options.core) };
    if (options['max-nodes'] !== undefined && options['max-nodes'] !== true) checkOptions.maxNodes = intOption(options['max-nodes'], 5000);
    const result = invariantCheck.checkInvariants(loadingGraph, invariants, checkOptions);
    const payload = Object.assign({ ok: result.satisfied, action: 'check', source }, result);
    if (options.json) emitJson(payload, result.satisfied ? 0 : 1);
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (sub === 'why-not') {
    const claimSelector = positional[0];
    const targetVerdict = positional[1];
    if (!claimSelector || !targetVerdict) {
      const message = 'usage: graph why-not <claim-id|selector> <targetVerdict>';
      if (options.json) emitJson({ ok: false, action: 'why-not', code: 'USAGE', error: message }, 1);
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + message + '\n');
      process.exit(1);
    }
    const loadingGraph = require('../lib/graph-store-bridge').loadGraph(pocketDir).graph;
    try {
      const result = require('../lib/invariant-check').whyNot(loadingGraph, String(claimSelector), String(targetVerdict));
      const payload = Object.assign({ ok: true, action: 'why-not' }, result);
      if (options.json) emitJson(payload, 0);
      console.log(JSON.stringify(payload, null, 2));
    } catch (error) {
      const code = error.code || 'WHY_NOT_FAILED';
      if (options.json) emitJson({ ok: false, action: 'why-not', code, error: error.message }, 1);
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + error.message + '\n');
      process.exit(1);
    }
    return;
  }

  // ---- graph 七查询：Query IR 命名查询只读子动作（3.9 M2）----
  // 与 MCP context_pocket_graph 的同名 action 共用 graphQuery.runNamedQuery，
  // 结果恒为 full-scan-reference 真值；参数/预算沿用既有 --max-nodes/--limit 形状。
  if (['deps-of', 'evidence-for', 'claims-by-file', 'tests-for-claim', 'active-at', 'conflicts', 'orphans'].includes(sub)) {
    const failNamed = (message, code) => {
      if (options.json) emitJson({ ok: false, action: sub, code: code || 'INVALID_QUERY', error: message }, 1);
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + message + '\n');
      process.exit(1);
    };
    const needArg = (value, usage) => {
      if (value === undefined || value === null || value === '' || value === true) failNamed(usage);
      return String(value);
    };
    let namedArgs = {};
    if (sub === 'deps-of' || sub === 'evidence-for' || sub === 'tests-for-claim') {
      namedArgs = { node: needArg(positional[0], sub + ' needs a node id') };
    } else if (sub === 'claims-by-file') {
      namedArgs = { path: needArg(positional[0], 'claims-by-file needs a file path') };
    } else if (sub === 'active-at') {
      const rawAsOf = needArg(positional[0] !== undefined && positional[0] !== null && positional[0] !== '' ? positional[0] : options['as-of'],
        'active-at needs an epoch day number or a YYYY-MM-DD date (--as-of)');
      // 数字直接用；日期串转 epoch-day（与 graph-primitives.toEpochDay 同口径）。
      // 纯数字日期不要被 Date.parse 当年份猜——先判纯整数。
      let asOf = null;
      if (/^-?\d+$/.test(rawAsOf.trim())) {
        asOf = Number(rawAsOf.trim());
      } else {
        try { asOf = require('../lib/graph-primitives').toEpochDay(rawAsOf); }
        catch (e) { failNamed('active-at: invalid date "' + rawAsOf + '" (expected epoch day or YYYY-MM-DD)'); }
      }
      if (asOf === null || !Number.isFinite(asOf)) failNamed('active-at needs an epoch day number or a YYYY-MM-DD date');
      namedArgs = { asOf };
    }
    const overrides = {};
    const budget = {};
    if (options['max-nodes'] !== undefined) budget.maxNodes = intOption(options['max-nodes'], 5000);
    if (options['max-visited'] !== undefined) budget.maxEdges = intOption(options['max-visited'], 20000);
    if (options.limit !== undefined) budget.limit = intOption(options.limit, 100);
    if (Object.keys(budget).length) overrides.budget = budget;
    let result;
    try {
      const bridge = require('../lib/graph-store-bridge');
      const loaded = bridge.loadGraph(pocketDir);
      const graph = loaded.graph;
      // 快档(graph-retrieval/v1):绑定通过时先走定位+名单,业务载荷与真值逐字相同;
      // 过期/损坏/缺失一律如实回退真值路径并在 plan.fallback 标注,不静默降级。
      let retrieval = null;
      try {
        const read = bridge.readStore(pocketDir);
        if (read.status === 'fresh' && read.manifest) {
          retrieval = bridge.loadRetrieval(pocketDir, {
            baseGraphRoot: read.manifest.graphRoot,
            baseStoreManifestHash: bridge.storeManifestHashOf(read.manifest),
            sourceSnapshotHash: require('../lib/memory-snapshot').snapshotIdentity(pocketDir).memoryDigest,
            nodeCount: graph.nodes.length,
            edgeCount: graph.edges.length,
          });
        }
      } catch (retrievalError) {
        retrieval = {
          locator: null,
          locatorBuffer: null,
          filterOrdinals: null,
          fallback: true,
          fallbackReason: retrievalError.code || 'STALE_RETRIEVAL_INDEX',
          fallbackMessage: retrievalError.message,
        };
      }
      result = graphQuery.runNamedQuery(graph, sub, namedArgs, overrides, retrieval);
    } catch (error) {
      failNamed(error.message, error.code || 'INVALID_QUERY');
    }
    result.action = sub;
    if (options.json) emitJson(result, 0);
    console.log(JSON.stringify(result, null, 2));
    if (result.truncated) {
      console.log(colorize(`  ⚠ truncated (${result.reason || 'budget'}) — omissions: ${JSON.stringify(result.omissions)}`, 'yellow'));
    }
    return;
  }

  // ---- graph stats / merkle：3.8 图存储的只读视图（现场派生，不写缓存） ----
  if (sub === 'stats' || sub === 'merkle') {
    const bridge = require('../lib/graph-store-bridge');
    const storeFail = (error) => {
      const payload = {
        ok: false,
        action: sub,
        code: error.code || 'E_GRAPH_STORE',
        error: error.message,
      };
      if (options.json) emitJson(payload, 1);
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + error.message + '\n');
      process.exit(1);
    };

    if (sub === 'stats') {
      let result;
      try {
        result = bridge.statsOf(pocketDir);
      } catch (error) {
        storeFail(error);
      }
      if (options.json) emitJson(result);
      console.log('');
      console.log(colorize('  ✅ Graph store (derived from current sources)', 'green'));
      console.log(`     Nodes: ${result.nodes} · Edges: ${result.edges} · Units: ${result.units}`);
      console.log(`     Sources: ${result.sources} · Leaves: ${result.leafCount} · Dangling edges: ${result.danglingEdges}`);
      console.log(`     Root: ${result.graphRoot}`);
      console.log(`     Serialized: ${result.serializedBytes} bytes · ${result.elapsedMs} ms`);
      console.log('');
      console.log(colorize('  Read-only: nothing was written; the JSONL cache is untouched.', 'dim'));
      console.log('');
      return;
    }

    const proofId = options.proof === undefined ? null : options.proof;
    const absentId = options.absent === undefined ? null : options.absent;
    if (proofId !== null && absentId !== null) {
      storeFail(new Error('graph merkle: --proof and --absent are mutually exclusive'));
    }
    if ((proofId !== null && (proofId === true || String(proofId).trim() === '')) ||
        (absentId !== null && (absentId === true || String(absentId).trim() === ''))) {
      storeFail(new Error('graph merkle: --proof / --absent need a node id'));
    }
    let result;
    try {
      result = bridge.merkleOf(pocketDir, {
        proof: proofId === null ? null : String(proofId).trim(),
        absent: absentId === null ? null : String(absentId).trim(),
      });
    } catch (error) {
      storeFail(error);
    }
    if (options.json) emitJson(result);
    console.log('');
    if (result.proof) {
      console.log(colorize('  ✅ Inclusion proof', 'green'));
      console.log(`     Node: ${result.proof.nodeId}`);
      console.log(`     Root: ${result.proof.root}`);
      console.log(`     Leaves: ${result.leafCount} · Siblings: ${(result.proof.siblings || []).length}`);
    } else if (result.absent) {
      console.log(colorize('  ✅ Exclusion proof', 'green'));
      console.log(`     Node: ${result.absent.nodeId}`);
      console.log(`     Root: ${result.absent.root}`);
      console.log(`     Leaves: ${result.leafCount}`);
    } else {
      console.log(colorize('  ✅ Graph Merkle root', 'green'));
      console.log(`     Root: ${result.graphRoot}`);
      console.log(`     Leaves: ${result.leafCount}`);
    }
    console.log('');
    console.log(colorize('  Read-only: nothing was written; the JSONL cache is untouched.', 'dim'));
    console.log('');
    return;
  }

  // ---- graph rebuild：强制重写缓存（旧 JSONL 审计视图 + 3.8 store，双写） ----
  if (sub === 'rebuild') {
    const r = writeGraphCache(pocketDir);
    let s;
    try {
      s = require('../lib/graph-store-bridge').writeStore(pocketDir);
    } catch (error) {
      if (options.json) {
        emitJson({ ok: false, action: 'rebuild', code: error.code || 'E_GRAPH_STORE', error: error.message }, 1);
      }
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + error.message + '\n');
      process.exit(1);
    }
    if (options.json) {
      emitJson({
        ok: true,
        action: 'rebuild',
        path: r.path,
        nodes: r.nodes,
        edges: r.edges,
        byType: r.stats.byType,
        bytes: r.bytes,
        store: {
          path: s.path,
          nodes: s.nodes,
          edges: s.edges,
          bytes: s.bytes,
          graphRoot: s.manifest.graphRoot,
          leafCount: s.manifest.leafCount,
        },
      });
    }
    console.log('');
    console.log(colorize('  ✅ Graph cache rebuilt', 'green'));
    console.log(`     Nodes: ${r.nodes} · Edges: ${r.edges}`);
    const parts = Object.keys(r.stats.byType).sort().map((t) => `${t} ${r.stats.byType[t]}`);
    if (parts.length) console.log(`     ${parts.join(' · ')}`);
    console.log(`     JSONL: ${path.relative(process.cwd(), r.path) || r.path} (${r.bytes} bytes)`);
    console.log(`     Store: ${path.relative(process.cwd(), s.path) || s.path} (${s.bytes} bytes, root ${s.manifest.graphRoot})`);
    console.log('');
    console.log(colorize('  Markdown files remain the single source of truth —', 'dim'));
    console.log(colorize('  the graph is a derived cache; delete it and rebuild anytime.', 'dim'));
    console.log('');
    return;
  }

  // ---- graph verify：旧 JSONL 审计视图 + 3.8 store 都校验（只报不写） ----
  if (sub === 'verify') {
    const bridge = require('../lib/graph-store-bridge');
    const deep = !!options.deep;
    let store;
    try {
      store = deep ? bridge.verifyDeepOf(pocketDir) : bridge.verifyStore(pocketDir);
    } catch (error) {
      if (options.json) {
        emitJson({ ok: false, action: 'verify', deep: deep, code: error.code || 'E_GRAPH_STORE', error: error.message }, 1);
      }
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + error.message + '\n');
      process.exit(1);
    }
    let legacy;
    try {
      legacy = verifyGraphCache(pocketDir);
    } catch (error) {
      legacy = { ok: false, status: 'corrupt', issues: [{ line: 0, problem: error.message }] };
    }

    const legacyCounts = legacy.status !== 'missing';
    const storeCounts = deep ? store.cache === 'store' : store.status !== 'missing';
    const ok = !!store.ok && (!legacyCounts || !!legacy.ok);
    let status;
    if (!store.ok) status = store.status || 'inconsistent';
    else if (legacyCounts && !legacy.ok) status = legacy.status;
    else if (storeCounts || legacyCounts) status = 'fresh';
    else status = 'missing';

    const payload = {
      ok: ok,
      action: 'verify',
      deep: deep,
      status: status,
      cache: storeCounts ? 'store' : (legacyCounts ? 'legacy' : 'none'),
      graphRoot: store.graphRoot,
      leafCount: store.leafCount,
      store: {
        ok: !!store.ok,
        status: store.status || (storeCounts ? 'fresh' : 'derived'),
        path: store.path,
        graphRoot: store.graphRoot,
        stats: store.stats,
        issues: store.issues,
      },
      legacy: {
        ok: !!legacy.ok,
        status: legacy.status,
        path: legacy.path,
        issues: legacy.issues,
      },
    };
    if (deep) {
      payload.nodes = store.nodes;
      payload.edges = store.edges;
      payload.leafCount = store.leafCount;
      payload.issues = store.issues || [];
    }
    // 失败必须退 1：--json 消费方（CI / hook）靠退出码分级，不能只看 ok 字段
    if (options.json) emitJson(payload, ok ? 0 : 1);

    console.log('');
    if (ok) {
      const where = storeCounts ? 'store' : (legacyCounts ? 'legacy JSONL' : 'none');
      console.log(colorize(`  ✅ Graph cache ${status === 'missing' ? 'not present' : 'matches the sources'}`, 'green'));
      console.log(`     Checked: ${where}${deep ? ' (deep)' : ''}`);
      if (payload.nodes !== undefined) {
        console.log(`     Nodes: ${payload.nodes} · Edges: ${payload.edges} · Leaves: ${payload.leafCount}`);
      } else if (store.stats) {
        console.log(`     Nodes: ${store.stats.nodes} · Edges: ${store.stats.edges}`);
      }
      if (store.graphRoot) console.log(`     Root: ${store.graphRoot}`);
      if (!storeCounts && !legacyCounts) {
        console.log(colorize('     No cache yet. Run "context-pocket-quan graph rebuild" to create one.', 'dim'));
      }
      console.log('');
      return;
    }

    console.log(colorize('  ❌ Graph cache does not match the sources:', 'red'));
    if (!store.ok) {
      if (store.reason) console.log(`     store: ${store.reason}`);
      for (const issue of store.issues || []) {
        console.log(`     store: ${issue.problem || issue.message || JSON.stringify(issue)}`);
      }
      if (store.freshGraphRoot) console.log(`     store: fresh root is ${store.freshGraphRoot}`);
    }
    if (legacyCounts && !legacy.ok) {
      if (legacy.reason) console.log(`     legacy: ${legacy.reason}`);
      for (const issue of legacy.issues || []) {
        console.log(`     legacy: ${issue.problem || issue.message || JSON.stringify(issue)}`);
      }
    }
    console.log('');
    console.log('     Fix: context-pocket-quan graph rebuild');
    console.log('');
    process.exit(1);
  }

  // ---- graph（查看）：fresh 用缓存，stale/corrupt/missing 现场自愈 ----
  const typeFilter = options.type === undefined || options.type === true || String(options.type).trim() === ''
    ? null
    : String(options.type).trim();
  if (typeFilter && !GRAPH_EDGE_TYPES.includes(typeFilter)) {
    failJson(options, 'graph: unknown edge type "' + typeFilter + '". Known types: ' + GRAPH_EDGE_TYPES.join(', ') + '.');
    console.error(colorize('\n  ❌ Error:', 'red') + ' Unknown edge type: ' + typeFilter);
    console.error('     Known types: ' + GRAPH_EDGE_TYPES.join(', ') + '\n');
    process.exit(1);
  }

  const limit = intOption(options.limit, 100);
  const r = readGraph(pocketDir);
  const graph = r.graph;

  let edges = graph.edges;
  if (typeFilter) edges = edges.filter((e) => e.type === typeFilter);
  const total = edges.length;
  const shown = limit === 0 ? edges : edges.slice(0, limit);

  if (options.json) {
    emitJson({
      ok: true,
      action: 'view',
      cache: {
        path: r.path,
        status: r.cacheStatus,
        rebuilt: r.rebuilt,
        previousStatus: r.previousStatus,
      },
      stats: graph.stats,
      nodes: graph.nodes,
      edges: shown,
      edgeCount: total,
      truncated: limit === 0 ? false : total > shown.length,
      type: typeFilter,
    });
  }

  const nodesByType = {};
  for (const n of graph.nodes) nodesByType[n.type] = (nodesByType[n.type] || 0) + 1;

  console.log('');
  console.log(colorize('  ContextPocket · Derived link graph', 'bold'));
  console.log('  ' + colorize('─'.repeat(40), 'dim'));
  const cacheNote = r.rebuilt
    ? `cache ${r.previousStatus} → rewritten`
    : 'cache: fresh';
  console.log(`  Nodes: ${graph.stats.nodes} (${Object.keys(nodesByType).sort().map((t) => `${nodesByType[t]} ${t}`).join(', ')})`);
  console.log(`  Edges: ${graph.stats.edges} — ${Object.keys(graph.stats.byType).sort().map((t) => `${t} ${graph.stats.byType[t]}`).join(' · ')}`);
  console.log(colorize(`  ${cacheNote} · ${path.relative(process.cwd(), r.path) || r.path}`, 'dim'));
  console.log('');

  if (typeFilter) {
    console.log(colorize(`  ${typeFilter} edges (${total}${limit !== 0 && total > shown.length ? `, showing first ${shown.length}` : ''}):`, 'cyan'));
  } else if (limit !== 0 && total > shown.length) {
    console.log(colorize(`  Edges (${total}, showing first ${shown.length} — --limit 0 for all, --type to filter):`, 'cyan'));
  } else {
    console.log(colorize(`  Edges (${total}):`, 'cyan'));
  }
  for (const e of shown) {
    const weak = e.evidence === 'weak' ? colorize(' · weak', 'yellow') : '';
    const via = e.via ? colorize(` · via ${e.via}`, 'dim') : '';
    console.log(`    ${e.from} ${colorize('—' + e.type + '→', 'magenta')} ${e.to}${weak}${via}`);
    const recorded = e.recordedAt === null || e.recordedAt === undefined ? 'unknown' : `T${e.recordedAt}`;
    const validTo = e.validTo === null || e.validTo === undefined ? '∞' : `T${e.validTo}`;
    console.log(colorize(`      source: ${e.source}${e.tId !== null && e.tId !== undefined ? ' · T' + e.tId : ''} · recorded ${recorded} · valid ${e.validFrom === null || e.validFrom === undefined ? 'unknown' : 'T' + e.validFrom}–${validTo}`, 'dim'));
  }
  if (shown.length === 0) {
    console.log(colorize('    (no edges' + (typeFilter ? ` of type "${typeFilter}"` : '') + ' derived from this pocket)', 'dim'));
  }
  console.log('');
  console.log(colorize('  Derived from log.md / log-archive.md / decisions.md / code-map.md —', 'dim'));
  console.log(colorize('  every edge cites its source line; weak evidence is marked.', 'dim'));
  console.log('');
}

// ============================================================
// 命令：graph impact --explain（影响分析报告）
// ============================================================

function printImpactReport(report) {
  console.log('');
  console.log(colorize('  ContextPocket · Impact analysis', 'bold'));
  console.log(`  target: ${report.target}`);
  console.log(colorize(`  reached ${report.summary.reached} node(s) · depth ≤ ${report.limits.maxDepth} · ` +
    `truncated: ${report.truncated ? 'YES' : 'no'}`, 'dim'));
  console.log('');

  const sections = [
    ['结论会被推翻', report.groups.overturnedClaims],
    ['ADR 需要重审', report.groups.decisionsToReview],
    ['测试证据失效', report.groups.invalidatedTestEvidence],
    ['需求需要复核', report.groups.requirementsAtRisk],
    ['契约受影响', report.groups.contractsAffected],
  ];
  for (const [title, items] of sections) {
    if (items.length === 0) continue;
    console.log(colorize(`  ${title} (${items.length})`, 'cyan'));
    for (const item of items) {
      const via = item.via ? ` · via ${item.via.edge} (${item.via.direction})` : '';
      console.log(`    - ${item.id}${via}`);
      console.log(colorize(`      ${String(item.label || '').slice(0, 120)}`, 'dim'));
      if (item.source) console.log(colorize(`      source: ${item.source}`, 'dim'));
    }
    console.log('');
  }
  if (report.evidenceGaps.length > 0) {
    console.log(colorize(`  ⚠ 证据不足 (${report.evidenceGaps.length})`, 'yellow'));
    for (const gap of report.evidenceGaps.slice(0, 20)) {
      console.log(`    - ${gap.nodeId} · ${gap.reason}`);
      if (gap.detail) console.log(colorize(`      ${gap.detail}`, 'dim'));
    }
    if (report.evidenceGaps.length > 20) {
      console.log(colorize(`    … ${report.evidenceGaps.length - 20} more`, 'dim'));
    }
    console.log('');
  }
  if (report.truncated) {
    console.log(colorize(`  ⚠ traversal stopped at ${JSON.stringify(report.limits)} — more impacts may exist.`, 'yellow'));
    console.log('');
  }
  console.log(colorize('  Every line above is a graph edge with a source; nothing here is a score.', 'dim'));
  console.log('');
}

// ============================================================
// Command: policy (project rule evaluation)
// ============================================================

function cmdPolicy(options, positional) {
  const pocketDir = ensurePocket(options);
  const wantsInit = !!options.init || (positional && positional[0] === 'init');

  if (wantsInit) {
    const result = policy.initPolicy(pocketDir);
    if (options.json) {
      emitJson(result, 0);
      return;
    }
    console.log('');
    console.log(result.action === 'created'
      ? colorize('  ✅ policy.md created', 'green')
      : colorize('  ℹ policy.md already exists — left untouched', 'yellow'));
    console.log(colorize('     Rules are declarative data; ContextPocket never executes them.', 'dim'));
    console.log('');
    return;
  }

  const report = policy.checkPolicy(pocketDir);
  if (options.json) {
    emitJson(report, report.ok ? 0 : 1);
    return;
  }

  console.log('');
  console.log(colorize('  ContextPocket · Project Policy', 'bold'));
  if (!report.exists) {
    console.log(colorize('  no policy.md in this pocket', 'dim'));
    console.log('     Create one with: context-pocket-quan policy --init');
    console.log('');
    return;
  }
  console.log(`  ${report.counts.rules} rule(s) · ${report.counts.satisfied} satisfied · ` +
    `${report.counts.violated} violated · ${report.counts.unknown} unknown`);
  console.log('');
  if (report.errors.length > 0) {
    console.log(colorize('  ⚠ policy errors', 'yellow'));
    for (const error of report.errors) console.log(`    - ${error.code}: ${error.message}`);
    console.log('');
  }
  for (const rule of report.rules) {
    const icon = rule.status === 'satisfied' ? colorize('✔', 'green')
      : rule.status === 'violated' ? colorize('✖', 'red') : colorize('?', 'yellow');
    console.log(`  ${icon} ${rule.id} · ${rule.title || '(untitled)'} · ${rule.severity}`);
    console.log(colorize(`      ${rule.op} · observed: ${rule.observed === null ? 'n/a' : rule.observed}` +
      (rule.reason ? ` · ${rule.reason}` : ''), 'dim'));
    if (rule.rationale) console.log(colorize(`      why: ${rule.rationale}`, 'dim'));
    if (rule.evidence.length > 0) console.log(colorize(`      evidence: ${rule.evidence.join(', ')}`, 'dim'));
  }
  console.log('');
  const failed = options.strict ? report.counts.violated : report.counts.blocking;
  if (failed > 0) {
    console.log(colorize(`  ❌ ${failed} rule(s) require action.`, 'red'));
    console.log('');
    process.exit(1);
  }
  console.log(colorize('  Rules are declarative data — nothing here executes project code.', 'dim'));
  console.log('');
}

// ============================================================
// Command: scenario (isolated contract comparison)
// ============================================================

function summarizeBeliefDelta(baseBelief, candidateBelief) {
  const before = new Map();
  for (const claim of baseBelief.claims || []) before.set(claim.id, claim);
  const changes = [];
  for (const claim of candidateBelief.claims || []) {
    const prev = before.get(claim.id);
    if (!prev || prev.derivedStatus !== claim.derivedStatus ||
        prev.bestPathStrength !== claim.bestPathStrength ||
        prev.independentSupportCount !== claim.independentSupportCount) {
      changes.push({
        id: claim.id,
        label: claim.label,
        before: prev ? prev.derivedStatus : null,
        after: claim.derivedStatus,
        beforeStrength: prev ? prev.bestPathStrength : null,
        afterStrength: claim.bestPathStrength,
        beforeIndependent: prev ? prev.independentSupportCount : 0,
        afterIndependent: claim.independentSupportCount,
      });
    }
  }
  return {
    baseCounts: baseBelief.counts || null,
    candidateCounts: candidateBelief.counts || null,
    changes,
  };
}

/**
 * scenario --task "..." --mutate <overlay.json> [--mutate ...] [--json]（3.10 M2）
 * 纯只读：在基线快照 + Overlay 图上编译候选 Capsule，与基线 Capsule 做 capsule-diff/v1；
 * 不复制 Pocket、不写盘、不触碰真实图与 Git。
 */
function runScenarioOverlay(pocketDir, options, positional) {
  const failOverlay = (message, code) => {
    if (options.json) emitJson({ ok: false, action: 'scenario-overlay', code: code || 'OVERLAY_ERROR', error: message }, 1);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + message + '\n');
    process.exit(1);
  };
  const task = options.task !== undefined && options.task !== true ? String(options.task) : (positional && positional[0] ? String(positional[0]) : '');
  if (!task.trim()) {
    failOverlay('--task "..." is required with --mutate (or pass the task as the first positional)', 'USAGE');
  }
  const overlayMod = require('../lib/scenario-overlay');
  const capsuleDiff = require('../lib/capsule-diff');
  const capsuleMod = require('../lib/context-capsule');
  const beliefMod = require('../lib/belief');
  const snapshot = require('../lib/memory-snapshot').createSnapshot(pocketDir);
  const provider = (dir, query, opts) => buildContextPack(dir, query, opts);

  let baseCapsule;
  try {
    baseCapsule = capsuleMod.buildCapsule(pocketDir, task, { snapshot, backgroundProvider: provider });
  } catch (error) {
    failOverlay(error.message, error.code || 'CAPSULE_ERROR');
  }
  const baseBelief = beliefMod.computeBelief(snapshot.nodeGraph);

  const files = Array.isArray(options.mutate) ? options.mutate : [options.mutate];
  const branches = [];
  for (let index = 0; index < files.length; index++) {
    const rawPath = String(files[index]);
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(path.resolve(rawPath), 'utf8'));
    } catch (error) {
      failOverlay('cannot read overlay ' + rawPath + ': ' + error.message, 'INVALID_OVERLAY_FILE');
    }
    const overlay = overlayMod.normalizeOverlayDocument(raw);
    const errors = overlayMod.validateOverlay(overlay);
    if (errors.length > 0) {
      const detail = errors.map((entry) => entry.code + ': ' + entry.message).join('; ');
      failOverlay(detail, errors[0].code);
    }
    let compiled;
    try {
      compiled = capsuleDiff.compileCapsuleForOverlay(pocketDir, task, overlay, { snapshot, backgroundProvider: provider });
    } catch (error) {
      failOverlay(error.message, error.code || 'OVERLAY_APPLY_FAILED');
    }
    let diff;
    try {
      diff = capsuleDiff.diffCapsules(baseCapsule, compiled.capsule, { overlay, graph: snapshot.nodeGraph });
    } catch (error) {
      failOverlay(error.message, error.code || 'CAPSULE_DIFF_FAILED');
    }
    const candidateBelief = beliefMod.computeBelief(compiled.graph);
    branches.push({
      id: overlay.id || ('overlay-' + (index + 1)),
      file: path.basename(rawPath),
      overlay,
      capsule: compiled.capsule,
      diff,
      beliefDelta: summarizeBeliefDelta(baseBelief, candidateBelief),
    });
  }

  const result = {
    ok: true,
    action: 'scenario-overlay',
    schema: 'scenario-overlay-result/v1',
    hypothetical: true,
    readOnly: true,
    task,
    base: {
      sourceSnapshotHash: baseCapsule.snapshot && baseCapsule.snapshot.sourceSnapshotHash || null,
      complete: !!baseCapsule.complete,
      counts: {
        hardConstraints: (baseCapsule.hardConstraints || []).length,
        directEvidence: (baseCapsule.directEvidence || []).length,
        decisions: (baseCapsule.decisions || []).length,
        testsAndFiles: (baseCapsule.testsAndFiles || []).length,
        conflicts: (baseCapsule.conflicts || []).length,
        gaps: (baseCapsule.gaps || []).length,
      },
    },
    branches,
  };

  if (options.json) emitJson(result, 0);

  console.log('');
  console.log(colorize('  ContextPocket · Scenario Overlay (hypothetical · read-only)', 'bold'));
  console.log(`  task: ${task}`);
  console.log(colorize('  hypothetical — overlays never touch main memory, caches or Git', 'dim'));
  console.log('');
  for (const branch of branches) {
    const diff = branch.diff;
    console.log(`  ▸ ${branch.id} · ${branch.file}`);
    console.log(`    capsule-diff: +${diff.added.length} −${diff.removed.length} ~${diff.changed.length}` +
      ` · constraints +${diff.constraintChanges.added.length} −${diff.constraintChanges.removed.length}` +
      ` ~${diff.constraintChanges.changed.length}` +
      (diff.constraintChanges.hidden ? colorize(` · hidden ${diff.constraintChanges.hidden}`, 'yellow') : '') +
      (diff.partial ? colorize(' · partial', 'yellow') : ''));
    console.log(colorize(`    causedBy ${diff.causedBy.length} · unexplained ${diff.unexplained.length}` +
      ` · coverage complete ${diff.coverageDelta.complete.before} → ${diff.coverageDelta.complete.after}`, 'dim'));
    for (const item of diff.added) console.log(colorize(`      + [${item.block}] ${String(item.text || '').slice(0, 100)}`, 'yellow'));
    for (const item of diff.removed) console.log(colorize(`      - [${item.block}] ${String(item.text || '').slice(0, 100)}`, 'green'));
    for (const item of diff.changed) console.log(colorize(`      ~ [${item.block}] ${String(item.text || '').slice(0, 100)}`, 'cyan'));
    for (const change of branch.beliefDelta.changes) {
      console.log(colorize(`      belief ${change.id}: ${change.before || '(new)'} → ${change.after}` +
        ` · strength ${change.beforeStrength || '-'} → ${change.afterStrength}`, 'dim'));
    }
    console.log('');
  }
  console.log(colorize('  isolation: main pocket unchanged = true · writes Git = false', 'dim'));
  console.log('');
}

function cmdScenario(options, positional) {
  const pocketDir = ensurePocket(options);
  if (options.mutate) {
    runScenarioOverlay(pocketDir, options, positional);
    return;
  }
  const source = positional[0] || options.scenario;
  if (!source) {
    failJson(options, 'a scenario file is required');
    console.error(colorize('\n  ❌ Error:', 'red') + ' a scenario file is required');
    console.error('     Usage: context-pocket-quan scenario <scenario.json> [--task "..."]\n');
    process.exit(1);
  }

  const result = scenarioAnalysis.runScenario(pocketDir, source, {
    task: options.task,
    depth: options.depth,
    maxNodes: options['max-nodes'],
    maxVisited: options['max-visited'],
  });

  if (options.json) {
    emitJson(result, 0);
    return;
  }

  console.log('');
  console.log(colorize('  ContextPocket · Scenario Analysis', 'bold'));
  console.log(`  task: ${result.task}`);
  console.log(`  base verdict: ${colorize(result.base.verdict, result.base.verdict === 'GO' ? 'green' : result.base.verdict === 'STOP' ? 'red' : 'yellow')}` +
    (result.base.reasonCodes.length ? colorize(` · ${result.base.reasonCodes.join(', ')}`, 'dim') : ''));
  console.log(colorize(`  hypothetical — branches never touch main memory or Git`, 'dim'));
  console.log('');

  for (const branch of result.branches) {
    console.log(`  ▸ ${branch.id} · ${branch.label}`);
    console.log(`    ${branch.transition}${branch.verdictChanged ? colorize('  (changed)', 'yellow') : colorize('  (unchanged)', 'dim')}` +
      (branch.reasonCodes.length ? colorize(` · ${branch.reasonCodes.join(', ')}`, 'dim') : ''));
    for (const item of branch.why.added) {
      console.log(colorize(`    + ${item.code}`, 'yellow'));
      for (const entry of item.items) {
        console.log(colorize(`        ${entry.claimId} · ${String(entry.text || '').slice(0, 100)} (${entry.source})`, 'dim'));
      }
    }
    for (const item of branch.why.removed) {
      console.log(colorize(`    - ${item.code}`, 'green'));
    }
    for (const report of branch.impact) {
      console.log(colorize(`    impact ${report.target}: ` +
        `${report.summary.overturnedClaims} claim(s), ${report.summary.decisionsToReview} ADR(s), ` +
        `${report.summary.invalidatedTestEvidence} test evidence, ${report.summary.evidenceGaps} evidence gap(s)` +
        (report.truncated ? ' [truncated]' : ''), 'dim'));
    }
    console.log('');
  }
  console.log(colorize(`  isolation: main pocket unchanged = ${result.isolation.mainPocketUnchanged} · writes Git = false`, 'dim'));
  console.log('');
}

// ============================================================
// Command: memory-diagnostics
// ============================================================

// ---- 3.10 M3：Task Outcome → Task Feedback → Maintenance Proposal（只提议、不写盘） ----
function runOutcomeImport(pocketDir, options) {
  const failOutcome = (code, message, extra) => {
    if (options.json) emitJson(Object.assign({ ok: false, action: 'outcome', code, error: message }, extra || {}), 1);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + message + '\n');
    process.exit(1);
  };
  const outcomeMod = require('../lib/task-outcome');
  const readJson = (file, label) => {
    try {
      return JSON.parse(fs.readFileSync(path.resolve(String(file)), 'utf8'));
    } catch (error) {
      failOutcome('INVALID_' + label + '_FILE', 'cannot read ' + label.toLowerCase() + ' ' + file + ': ' + error.message);
    }
  };

  const outcomeDoc = readJson(options.outcome, 'OUTCOME');
  const outcomeErrors = outcomeMod.validateOutcome(outcomeDoc);
  if (outcomeErrors.length > 0) {
    failOutcome(outcomeErrors[0].code, outcomeErrors.map((entry) => entry.code + ': ' + entry.message).join('; '), { errors: outcomeErrors });
  }
  if (options['capsule-file'] === undefined || options['capsule-file'] === true) {
    failOutcome('USAGE', '--capsule-file <capsule.json> is required with --outcome');
  }
  const capsuleDoc = readJson(options['capsule-file'], 'CAPSULE');
  if (!capsuleDoc || typeof capsuleDoc !== 'object' || Array.isArray(capsuleDoc)) {
    failOutcome('INVALID_CAPSULE_FILE', 'capsule JSON must be an object');
  }
  const feedback = outcomeMod.analyzeOutcome(outcomeDoc, {
    capsule: capsuleDoc,
    projectRoot: path.dirname(path.resolve(pocketDir)),
  });
  const { snapshotId } = require('../lib/memory-snapshot').snapshotIdentity(pocketDir);
  const proposal = outcomeMod.generateProposal(outcomeDoc, feedback, { snapshotId });

  const result = {
    ok: true,
    action: 'outcome',
    writePolicy: 'propose-only',
    outcome: {
      capsuleId: outcomeDoc.capsuleId,
      snapshotId: outcomeDoc.snapshotId,
      task: outcomeDoc.task,
      tests: Array.isArray(outcomeDoc.tests) ? outcomeDoc.tests.length : 0,
    },
    feedback,
    proposal,
  };

  if (options.propose) {
    let converted;
    try {
      converted = outcomeMod.proposalToChangeSet(pocketDir, proposal);
    } catch (error) {
      result.convertError = { code: error.code || 'CHANGESET_FAILED', message: error.message };
      converted = null;
    }
    if (converted) {
      result.converted = converted.ok;
      if (converted.ok) {
        result.changeSet = converted.changeSet;
        result.applied = converted.applied;
        result.skipped = converted.skipped;
      } else {
        result.conversionCode = converted.code;
        result.conversionMessage = converted.message || null;
        result.skipped = converted.skipped || [];
      }
    }
    if (options.out && options.out !== true && result.changeSet) {
      const target = path.resolve(String(options.out));
      fs.writeFileSync(target, JSON.stringify(result.changeSet, null, 2) + '\n', 'utf-8');
      result.out = target;
    }
  }

  if (options.json) emitJson(result, 0);

  console.log('');
  console.log(colorize('  ContextPocket · Task Outcome', 'bold'));
  console.log(`  outcome: task ${result.outcome.task || '(none)'} · capsule ${String(result.outcome.capsuleId || '').slice(0, 24)} · tests ${result.outcome.tests}`);
  console.log(`  feedback: used ${feedback.usedSources.matched.length} matched ${feedback.usedSources.unmatched.length} unmatched` +
    ` · unused ${feedback.unusedSources.length} (unused ≠ useless)` +
    ` · missing evidence ${feedback.missingEvidence.length}`);
  console.log(`  proposal ${proposal.id} · ${proposal.actions.length} action(s)` +
    (proposal.actions.length ? ' · requires approval: ' + proposal.actions.map((action) => action.action).join(', ') : ''));
  if (options.propose) {
    if (result.changeSet) {
      console.log(colorize(`  ChangeSet ${result.changeSet.id} · ${result.changeSet.changes.length} change(s) · applied ${result.applied.length} · skipped ${result.skipped.length}`, 'cyan'));
      console.log(colorize('  Nothing has been written. Apply with review --changeset <file> --apply --approve <ids>.', 'dim'));
    } else {
      console.log(colorize(`  no ChangeSet: ${result.conversionCode || (result.convertError && result.convertError.code) || 'not convertible'}`, 'dim'));
    }
  } else {
    console.log(colorize('  Nothing has been written. Re-run with --propose to preview a ChangeSet.', 'dim'));
  }
  console.log('');
}

function cmdMemoryDiagnostics(options) {
  const pocketDir = ensurePocket(options);
  if (options.outcome) {
    runOutcomeImport(pocketDir, options);
    return;
  }
  const result = options.propose
    ? memoryDiagnostics.propose(pocketDir, { now: options.now })
    : memoryDiagnostics.scan(pocketDir);

  if (options.out) {
    const target = path.resolve(String(options.out));
    if (result.changeSet) {
      fs.writeFileSync(target, JSON.stringify(result.changeSet, null, 2) + '\n', 'utf-8');
    }
  }

  if (options.json) {
    const payload = Object.assign({}, result);
    if (options.out) payload.out = path.resolve(String(options.out));
    emitJson(payload, result.ok ? 0 : 1);
    return;
  }

  console.log('');
  console.log(colorize('  ContextPocket · Memory Diagnostics', 'bold'));
  console.log(`  ${result.counts.findings} finding(s) · ${result.counts.suggestable} suggestable · ${result.counts.advisory} advisory`);
  const categories = Object.keys(result.counts.byCategory).sort();
  if (categories.length > 0) {
    console.log(colorize('  ' + categories.map((key) => `${key} ${result.counts.byCategory[key]}`).join(' · '), 'dim'));
  }
  console.log('');
  for (const finding of result.findings) {
    const icon = finding.severity === 'error' ? colorize('✖', 'red')
      : finding.severity === 'warning' ? colorize('⚠', 'yellow') : colorize('·', 'dim');
    console.log(`  ${icon} [${finding.category}] ${finding.kind}`);
    console.log(`    ${finding.message}`);
    if (finding.suggestion) {
      console.log(colorize(`    suggestion: ${finding.suggestion.file} · ${finding.suggestion.field} ` +
        `"${finding.suggestion.from}" → "${finding.suggestion.to}"`, 'cyan'));
    } else if (finding.nextStep) {
      console.log(colorize(`    next: ${finding.nextStep}`, 'dim'));
    }
  }
  console.log('');
  if (options.propose) {
    if (!result.changeSet) {
      console.log(colorize('  ' + result.message, 'dim'));
    } else {
      console.log(`  ChangeSet ${result.changeSet.id} · ${result.changeSet.changes.length} change(s) · ready: ${result.preview.ready}`);
      for (const status of result.preview.statuses) {
        console.log(`    - ${status.id} · ${status.file} · ${status.status}${status.reason ? ' (' + status.reason + ')' : ''}`);
      }
      console.log('');
      console.log(colorize('  Nothing has been written. Apply with:', 'dim'));
      console.log('    context-pocket-quan review --changeset ' + (options.out ? path.resolve(String(options.out)) : '<file>') +
        ' --apply --approve ' + result.changeSet.changes.map((change) => change.id).join(','));
    }
    console.log('');
    return;
  }
  console.log(colorize('  Suggestions require review; preview a ChangeSet with --propose.', 'dim'));
  console.log('');
}

// ============================================================
// 命令：log append
// ============================================================

function cmdLogAppend(options) {
  const pocketDir = ensurePocket(options);

  if (missingValue(options, 'gist')) {
    failJson(options, '--gist is required (and needs a value)');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --gist is required');
    console.error('     Usage: context-pocket-quan log append --gist "one-line summary"\n');
    process.exit(1);
  }

  // 字段形状与 MCP 入口共用一份定义（lib/fields.js），见该文件头的原因说明
  const fields = turnFields(options);
  // 写时冲突闸默认开；`--no-conflict-check` 是唯一把它关掉的入口（大块历史里
  // 每次 append 都要多读一遍 pocket，用户明确不要时才省掉）
  if (options['no-conflict-check']) fields.conflictCheck = false;
  const result = appendLogBlock(pocketDir, fields);

  if (!options.json) {
    // 打的是还原成一句话的时间，不是 `--- WHEN: … ---` 那行格式；--json 里仍给逐字的行
    const whenText = describeWhenLine(result.when);
    const whenSuffix = whenText ? '\n  ' + colorize('⏱  ' + whenText, 'dim') : '';
    // 用户给了时间、却因为 pocket 还停在 v1 而没落盘 —— 这必须说出来，不能当没事发生
    const skipSuffix = result.whenSkipped
      ? '\n  ' + colorize(`⚠️  ${result.whenSkipped}`, 'yellow')
      : '';
    console.log(`\n  ✅ T${result.tId} added: ${fields.gist}\n` + whenSuffix + skipSuffix);

    // 本轮新建的块缺了 verify 会判 ERROR 的小节：当场说，别等 archive/migrate/提交撞墙。
    // 只报这一块（不回扫历史），否则老 pocket 每次 append 都会被别人的漏记刷屏。
    if (result.missingSections && result.missingSections.length > 0) {
      console.log(colorize(`  ⚠️  T${result.tId} 没有 ${result.missingSections.join(' / ')} 节 — verify 会判成 ERROR 并拦住 archive/migrate/提交：`, 'yellow'));
      for (const title of result.missingSections) {
        const flag = title === 'User' ? '--user' : '--action';
        console.log(colorize(`     context-pocket-quan log amend ${result.tId} ${flag} "…"\n`, 'dim'));
      }
    }

    // 检出的冲突已经写进本块的 Conflicts 节；这里只负责让人当场看见
    if (result.conflictsWritten > 0) {
      console.log(colorize(`  ⚔️  ${result.conflictsWritten} 条冲突已记入 T${result.tId} 的 Conflicts 节：`, 'yellow'));
      for (const f of result.autoConflicts.filter((x) => x.severity === 'critical' || x.severity === 'warning')) {
        console.log(`     · [${f.severity}] ${f.message}`);
      }
      console.log('');
    }
    if (result.conflictCheckError) {
      console.log(colorize(`  ⚠️  本轮没做冲突检查：${result.conflictCheckError}`, 'yellow') + '\n');
    }
  }

  // 副作用：更新 hub 活跃信息 + 刷新搜索索引（都 best-effort，不阻断记录）
  afterWrite(pocketDir, {
    latestT: result.tId,
    gist: fields.gist,
    index: !options['no-index'],
  });

  const verifyResult = options.verify ? verify(pocketDir) : null;

  if (options.json) {
    const failed = verifyResult !== null && verifyResult.errorCount > 0;
    emitJson({
      ok: !failed,
      tId: result.tId,
      gist: fields.gist,
      // v2 及以上才有时间行；null 说明这个 pocket 还是 v1（migrate --to latest 之后才会有）
      when: result.when || null,
      // 非 null = 调用方给了 --when，但这一轮的时间没能落盘，原因写在里面
      whenSkipped: result.whenSkipped || null,
      // 本轮新建块里缺的必需小节（verify 会判 ERROR）；空数组 = 这一条写得齐
      missingSections: result.missingSections || [],
      // 写时冲突闸：all 是全部检出（含只提示、不写进块的 info 那条），
      // conflictsWritten 是已进本块 Conflicts 节的条数；skipped/error 说明这一轮没检查成
      autoConflicts: result.autoConflicts,
      conflictsWritten: result.conflictsWritten,
      conflictCheckSkipped: result.conflictCheckSkipped,
      conflictCheckError: result.conflictCheckError,
      verify: verifyResult,
    }, failed ? 1 : 0);
  }

  if (verifyResult !== null && verifyResult.errorCount > 0) {
    console.log(colorize('  ⚠️  Verification found errors:\n', 'yellow'));
    console.log(formatVerifyResult(verifyResult, { quiet: true }));
    process.exit(1);
  }
}

// ============================================================
// 命令：log amend
// ============================================================

function cmdLogAmend(options, positional) {
  const pocketDir = ensurePocket(options);

  const tArg = positional[0] || tIdOption(options);
  const tId = toTId(tArg);

  if (!tId || Number.isNaN(tId)) {
    failJson(options, 'a T-id is required. Usage: context-pocket-quan log amend 3 --user "用户当时的原话" (or --t-id 3, aliases --t/--id)');
    console.error(colorize('\n  ❌ Error:', 'red') + ' a T-id is required');
    console.error('     Usage: context-pocket-quan log amend 3 --user "用户当时的原话"');
    console.error('     (also accepted: --t-id <n>, --t <n>, --id <n>)\n');
    process.exit(1);
  }

  const payload = sectionFields(options);

  if (!hasAnySection(payload)) {
    failJson(options, 'nothing to amend — pass at least one section');
    console.error(colorize('\n  ❌ Error:', 'red') + ' nothing to amend — pass at least one section');
    console.error('     Usage: context-pocket-quan log amend ' + tId + ' --user "用户当时的原话"\n');
    process.exit(1);
  }

  const result = amendLogBlock(pocketDir, tId, payload);

  if (!result.success) {
    failJson(options, result.error);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + result.error + '\n');
    process.exit(1);
  }

  // 刷新搜索索引（新增的 User / Action 段应可被搜到）
  afterWrite(pocketDir, { index: !options['no-index'] });

  // JSON 在副作用之后输出：消费方紧接着 search 也应看到新内容
  if (options.json) {
    emitJson({
      ok: true,
      tId,
      filled: result.filled,
      skipped: result.skipped,
      unchanged: !!result.unchanged,
      // amend 的时间行可能被拒（历史不回写）或被换掉，note 说明到底改没改
      whenNote: result.when || null,
    });
  }

  if (result.when) {
    // v1 pocket / 解析失败 / 覆盖被拒都只会有一句话说明，不会改动文件
    console.log(colorize('\n  ⏱  ' + result.when, 'dim'));
  }

  if (result.unchanged && !result.when) {
    console.log(`\n  ℹ️  T${tId} already has those sections — nothing changed (existing content is never overwritten)`);
  } else {
    console.log(`\n  ✅ T${tId} amended — filled: ${result.filled.join(', ')}`);
  }

  if (result.skipped.length > 0) {
    console.log(colorize(`     already present, left untouched: ${result.skipped.join(', ')}`, 'dim'));
  }
}

// ============================================================
// 命令：absolute add
// ============================================================

function cmdAbsoluteAdd(options, positional) {
  const pocketDir = ensurePocket(options);

  const text = positional[0] || textOption(options, 'text');
  if (!text) {
    failJson(options, 'the requirement text is required');
    console.error(colorize('\n  ❌ Error:', 'red') + ' the requirement text is required');
    console.error('     Usage: context-pocket-quan absolute add --text "绝不允许改 X 的 API 形状"\n');
    process.exit(1);
  }

  const createdArg = tIdOption(options);
  // `--t-id` 给了就得是个号。以前 `--t abc` 会被 intOption 静默归成 undefined，
  // 于是这条 🔒 盖到"最新一轮"上——用户指名的是 abc，落盘的号却是猜的。
  const createdTId = createdArg === undefined ? undefined : toTId(createdArg);
  if (createdTId !== undefined && Number.isNaN(createdTId)) {
    failJson(options, 'Invalid T-id: ' + createdArg);
    console.error(colorize('\n  ❌ Error:', 'red') + ' Invalid T-id: ' + createdArg);
    console.error('     Usage: context-pocket-quan absolute add --text "…" --t-id <n>\n');
    process.exit(1);
  }

  const result = addAbsoluteEntry(pocketDir, {
    text,
    gist: textOption(options, 'gist'),
    createdAt: createdTId,
  });

  if (options.json) emitJson({ ok: true, absolute: result });

  console.log(`\n  ✅ 🔒 added to absolute.md (${result.count} entries) · T${result.tId}`);
  console.log(colorize('     Never compressed, never archived. Verify before acting on it.', 'dim'));
  console.log('');
}

// ============================================================
// 命令：req add
// ============================================================

function cmdReqAdd(options, positional) {
  const pocketDir = ensurePocket(options);

  const text = positional[0] || textOption(options, 'text');
  if (!text) {
    failJson(options, 'requirement text is required');
    console.error(colorize('\n  ❌ Error:', 'red') + ' requirement text is required');
    console.error('     Usage: context-pocket-quan req add "requirement text"\n');
    process.exit(1);
  }

  const result = addRequirement(pocketDir, {
    text,
    tags: toList(options.tags),
    status: textOption(options, 'status') || 'Open',
    uncertain: !!options.uncertain,
    impl: toList(options.impl),
  });

  if (options.json) emitJson({ ok: true, requirement: result });

  const prefix = options.uncertain ? '❓ ' : '';
  console.log(`\n  ✅ ${prefix}R${result.rId} added: ${text}\n`);
}

// ============================================================
// 命令：decision add
// ============================================================

function cmdDecisionAdd(options) {
  const pocketDir = ensurePocket(options);
  const title = textOption(options, 'title');

  if (!title) {
    failJson(options, '--title is required (and needs a value)');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --title is required');
    console.error('     Usage: context-pocket-quan decision add --title "Use X over Y"');
    console.error('            --context "..." --options "..." --decision "..."\n');
    process.exit(1);
  }

  const result = addDecision(pocketDir, {
    title,
    context: textOption(options, 'context') || '',
    options: textOption(options, 'options') || '',
    decision: textOption(options, 'decision') || '',
    consequences: textOption(options, 'consequences') || '',
    supersedes: textOption(options, 'supersedes') || 'none',
  });

  if (options.json) emitJson({ ok: true, decision: result });

  console.log(`\n  ✅ ADR-${result.adrId} added: ${title}\n`);
}

// ============================================================
// 命令：handoff
// ============================================================

function cmdHandoff(options) {
  const pocketDir = ensurePocket(options);

  // 读侧：不写文件，只给下一个会话 / Agent 的开工前视图。
  if (options.read) {
    const view = require('../lib/handoff-path').readHandoffView(pocketDir, {
      full: !!options.full, force: !!options.force,
    });
    if (options.json) emitJson({ ok: view.ok, view: view }, view.ok ? 0 : 1);
    if (!view.ok) {
      console.log('\n  ⚠️  ' + view.message + '\n');
      process.exitCode = 1;
      return;
    }
    console.log('\n' + view.lines.join('\n'));
    if (view.questions.length > 0) {
      console.log('\n  ❓ Confirm with the user before acting:');
      for (const q of view.questions) console.log('     - ' + q);
    }
    console.log('');
    return;
  }

  const format = textOption(options, 'format');
  if (format && format !== 'v2') {
    const message = 'handoff --format supports only v2';
    if (options.json) emitJson({ ok: false, action: 'handoff', code: 'INVALID_HANDOFF_FORMAT', error: message }, 1);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + message + '\n');
    process.exitCode = 1;
    return;
  }
  const result = generateHandoff(pocketDir, {
    format,
    maxTokens: intOption(options['max-tokens'], undefined),
  });

  if (options.json) emitJson({ ok: true, handoff: result });

  console.log(`\n  ✅ Handoff generated: T${result.tId} · ${result.date}`);
  if (result.maxTokens) {
    console.log(`     Budget: ~${result.estimatedTokens} / ${result.maxTokens} tokens`
      + (result.trimmed.length > 0 ? ` · trimmed: ${result.trimmed.join(', ')}` : '')
      + (result.overBudget ? ' · over budget (section 0 is never trimmed)' : ''));
  }
  console.log(`     File: ContextPocket/handoff.md\n`);
}

// ============================================================
// 命令：archive
// ============================================================

function cmdArchive(options) {
  const pocketDir = ensurePocket(options);

  // 缺省时由 archiveLog 读 config.md 的 recent_keep
  const keepLast = intOption(options['keep-last']);
  const dryRun = !!options['dry-run'];

  try {
    const result = archiveLog(pocketDir, { keepLast, dryRun });

    // 归档改变了 T-block 分布 → 静默刷新索引（在输出之前完成，json 消费方接着 search 也一致）
    afterWrite(pocketDir, { index: !dryRun && !result.skipped });

    if (options.json) emitJson(Object.assign({ ok: true }, result));

    console.log('');
    if (result.skipped) {
      console.log(colorize('  ℹ️  Archive skipped:', 'cyan'));
      console.log(`     ${result.reason}`);
      console.log('');
      return;
    }

    if (dryRun) {
      console.log(colorize('  📋 Archive plan (dry-run):', 'bold'));
    } else {
      console.log(colorize('  ✅ Archive completed!', 'green'));
    }

    console.log(`     Archived: ${result.archivedCount} blocks (T${result.firstArchivedId}–T${result.lastArchivedId})`);
    console.log(`     Kept: ${result.keptCount} blocks (T${result.firstKeptId}–T${result.lastKeptId})`);
    console.log('');

    if (result.summary.length > 0) {
      console.log(colorize('  Archive summary:', 'bold'));
      for (const line of result.summary) {
        console.log(`     ${line}`);
      }
      console.log('');
    }

    if (dryRun) {
      console.log(colorize('  (dry-run: no files were modified)', 'dim'));
      console.log('');
    }
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

// ============================================================
// 命令：repair
// ============================================================

/**
 * 修 T 编号撞车（两个 Agent 各写各的，合并后 log.md 里出现两个 `## T9`）。
 *
 * 为什么默认不动引用：`T9` 在撞号历史里同时指过两块，"这一处引用说的是哪一块"
 * 只有读的人知道。工具替人猜一次，就等于往历史里写了一句没根据的话。
 */
function cmdRepair(options) {
  const pocketDir = ensurePocket(options);

  let result;
  try {
    result = repairLogIds(pocketDir, {
      dryRun: !!options['dry-run'],
      applyRefs: !!options['apply-refs'],
      author: options.author,
    });
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
    return;
  }

  if (!result.success) {
    failJson(options, result.error);
    console.error(colorize('\n  ❌ ' + result.error, 'red'));
    console.error('');
    process.exit(1);
  }

  // 编号变了就要重建搜索索引（旧索引里的 T 号已经指错了地方）
  if (!result.dryRun && result.changed) afterWrite(pocketDir, { latestT: result.latestTAfter, index: true });

  if (options.json) {
    emitJson(Object.assign({ ok: true }, result));
    return;
  }

  console.log('');
  if (!result.changed) {
    console.log(colorize('  ✅ Nothing to repair: ' + result.message, 'green'));
    console.log('');
    return;
  }

  console.log(colorize(result.dryRun ? '  📋 Repair plan (dry-run):' : '  ✅ Repair completed:', 'bold'));
  console.log(`     ${result.message}`);
  console.log('');

  console.log(colorize('  Renumbered:', 'bold'));
  for (const c of result.renumbered) {
    console.log(`     T${c.from} → T${c.to}   (log.md:${c.line})  ${c.heading}`);
  }
  console.log('');

  if (result.references.length > 0) {
    const shown = result.references.slice(0, 20);
    console.log(colorize(result.applyRefs
      ? `  References rewritten (${result.references.length}):`
      : `  References still naming an old T-id (${result.references.length}; not rewritten — add --apply-refs):`, 'yellow'));
    for (const r of shown) {
      console.log(`     ${r.file}:${r.line}  T${r.from} → T${r.to}   ${r.text.slice(0, 90)}`);
    }
    if (result.references.length > shown.length) {
      console.log(colorize(`     … +${result.references.length - shown.length} more (--json for the full list)`, 'dim'));
    }
    console.log('');
  }

  const fileNames = result.fileNames || [];
  if (fileNames.length > 0) {
    console.log(colorize(`  📎 Attachment file names still carry an old id (${fileNames.length}) — never rewritten,`
      + ' renaming a file is `mv`, not a text edit:'));
    for (const f of fileNames.slice(0, 20)) {
      console.log(`     ${f.file}:${f.line}  ${f.command}`);
    }
    if (fileNames.length > 20) {
      console.log(colorize(`     … +${fileNames.length - 20} more (--json for the full list)`, 'dim'));
    }
    console.log(colorize('     run the mv inside ContextPocket/, then `context-pocket-quan verify` to confirm the links hold', 'dim'));
    console.log('');
  }

  if (result.stillShadowed && result.stillShadowed.length > 0) {
    console.log(colorize(`  ⚠️  T${result.stillShadowed.join(', T')} 与 log-archive.md 里的编号同名：` +
      ' recall/search 会显示 log.md 那块、把归档那份遮住。归档声明只读，repair 不替它改号。', 'yellow'));
    console.log('');
  }

  if (result.recordTId) {
    console.log(colorize(`  📝 记录块：T${result.recordTId}（编号被工具动过这件事本身进了历史）`, 'dim'));
    console.log('');
  }
}

// ============================================================
// 命令：state update
// ============================================================

function cmdStateUpdate(options) {
  const pocketDir = ensurePocket(options);

  // 字段抽取与守卫只有一处定义（lib/fields.js stateUpdateFields），CLI 与 MCP
  // 共用 —— 键名拼写差异（--next-step / nextStep）也在那里抹平。
  const { fields, invalid } = stateUpdateFields(options);

  // 「一个文本字段都没给」= 只刷新头号的 T（帮助文本就是这么承诺的）。
  // 「给了字段却没给值」是另一回事 —— 那仍然是什么都没打算改，要报错。
  if (invalid) {
    failJson(options, 'at least one option is required (--summary / --next-step / --pitfall)');
    console.error(colorize('\n  ❌ Error:', 'red') + ' At least one option is required');
    console.error('     Usage: context-pocket-quan state update [--summary "..."] [--next-step "..."] [--pitfall "..."]');
    console.error('     (a flag with no value counts as "not given" — nothing was written)\n');
    process.exit(1);
  }

  const result = updateState(pocketDir, fields);

  if (options.json) emitJson({ ok: true, state: result });

  console.log('');
  console.log(colorize('  ✅ state.md updated', 'green'));
  console.log(`     Updated fields: ${result.updatedFields.join(', ')}`);
  console.log(`     Latest T: T${result.latestT}`);
  console.log('');
}

// ============================================================
// 命令：preferences update
// ============================================================

function cmdPreferencesUpdate(options) {
  const pocketDir = ensurePocket(options);

  if (missingValue(options, 'key')) {
    failJson(options, '--key is required (and needs a value)');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --key is required');
    console.error('     Usage: context-pocket-quan preferences update --key "..." --value "..."\n');
    process.exit(1);
  }

  if (options.value === undefined || options.value === true) {
    failJson(options, '--value is required (and needs a value)');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --value is required');
    console.error('     Usage: context-pocket-quan preferences update --key "..." --value "..."\n');
    process.exit(1);
  }

  const result = updatePreferences(pocketDir, {
    key: options.key,
    value: options.value,
  });

  if (options.json) emitJson({ ok: true, preference: result });

  console.log('');
  const action = result.isNew ? 'added' : 'updated';
  console.log(colorize(`  ✅ Preference ${action}:`, 'green'));
  console.log(`     ${result.key}: ${result.value}`);
  console.log(`     Latest T: T${result.latestT}`);
  console.log('');
}

// ============================================================
// 命令：code-map update
// ============================================================

function cmdCodeMapUpdate(options) {
  const pocketDir = ensurePocket(options);
  const diffOnly = !!options.diff;
  // --apply 是"采纳建议"，本身就意味着要先有建议 —— 自动带上 autoSuggest
  const autoSuggest = !!(options['auto-suggest'] || options.apply);
  const interactive = !!options.interactive;

  if (interactive && (options.json || options.__editionMode === 'agent')) {
    const why = options.__editionMode === 'agent'
      ? 'agent 模式不提供交互提问；请改用 --auto-suggest [--apply] --json'
      : '--interactive needs a human at the keyboard; use --auto-suggest [--apply] --json for machine mode';
    failJson(options, why);
    console.error(colorize('\n  ❌ Error:', 'red') + ' --interactive 不能与 --json 或 agent 模式同用，机器模式请走 --auto-suggest [--apply]');
    console.error('');
    process.exit(1);
    return;
  }

  try {
    if (interactive) {
      // async 路径：同步 try 接不住 readline 期间的抛错，自己兜
      runCodeMapInteractive(pocketDir, options).catch((e) => {
        failJson(options, e.message);
        console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
        console.error('');
        process.exit(1);
      });
      return;
    }

    // --apply：把建议当描述采纳；其余旗标原样透传
    const previewOpts = { diffOnly, autoSuggest };
    let result;
    if (options.apply) {
      const preview = updateCodeMap(pocketDir, { diffOnly: true, autoSuggest: true });
      const descOverrides = {};
      for (const [p, sug] of Object.entries(preview.suggestions || {})) descOverrides[p] = sug.text;
      result = updateCodeMap(pocketDir, { autoSuggest: true, descOverrides });
      // 写后这些路径已脱离 undescribed，result.suggestions 会空——
      // 展示采纳名单用 preview 那份，只留真正落盘的
      const appliedSet = new Set(result.applied || []);
      result.suggestions = Object.fromEntries(
        Object.entries(preview.suggestions || {}).filter(([p]) => appliedSet.has(p))
      );
    } else {
      result = updateCodeMap(pocketDir, previewOpts);
    }

    if (options.json) emitJson(Object.assign({ ok: true }, result));

    printCodeMapChanges(result, { diffOnly, autoSuggest, applied: !!options.apply });
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

// 变更清单：git-status 风格的一行一个。写 / 不写都复用这份渲染。
function codeMapChangeLines(result) {
  const lines = [];
  for (const d of result.addedDirs || []) lines.push('  ' + colorize(' A+ ', 'green') + d);
  for (const f of result.added || []) lines.push('  ' + colorize(' A  ', 'green') + f);
  for (const f of result.modified || []) lines.push('  ' + colorize(' M  ', 'yellow') + f);
  for (const rn of result.renamed || []) {
    lines.push('  ' + colorize(' R  ', 'cyan') + rn.from + colorize(' → ', 'dim') + rn.to);
  }
  for (const d of result.removedDirs || []) lines.push('  ' + colorize(' D- ', 'red') + d);
  for (const f of result.removed || []) lines.push('  ' + colorize(' D  ', 'red') + f);
  return lines;
}

function printCodeMapChanges(result, mode) {
  const changeCount = (result.added || []).length + (result.addedDirs || []).length
    + (result.modified || []).length + (result.renamed || []).length
    + (result.removed || []).length + (result.removedDirs || []).length;

  console.log('');
  if (changeCount > 0) {
    console.log(colorize(mode.diffOnly ? '  📋 code-map diff (not written)' : '  📋 code-map changes', 'bold'));
    for (const line of codeMapChangeLines(result)) console.log(line);
    console.log('');
  }

  if (!mode.diffOnly) {
    console.log(colorize('  ✅ code-map.md updated', 'green'));
    console.log(`     Added: ${result.addedCount} files · Modified: ${(result.modified || []).length} · Renamed: ${(result.renamed || []).length} · Removed: ${result.removedCount} files · Existing: ${result.existingCount} files`);
    console.log('');
  } else {
    console.log(colorize('  ℹ️  dry run — code-map.md not written. Run without --diff to apply.', 'dim'));
    console.log('');
  }

  const sugEntries = Object.entries(result.suggestions || {});
  if (mode.autoSuggest && sugEntries.length > 0) {
    console.log(colorize(mode.applied ? '  💡 Applied description candidates:' : '  💡 Description candidates (from log):', 'cyan'));
    for (const [p, sug] of sugEntries.slice(0, 15)) {
      console.log(`     ${p} ${colorize('→', 'dim')} ${sug.text}`);
    }
    if (sugEntries.length > 15) console.log(colorize(`     ... and ${sugEntries.length - 15} more`, 'dim'));
    if (!mode.applied) {
      console.log(colorize('     (nothing written — re-run with --apply to accept, or --interactive to choose one by one)', 'dim'));
    }
    console.log('');
  }

  if (!mode.diffOnly && (result.carriedDescriptions || []).length > 0) {
    console.log(colorize('  📎 Descriptions carried with renamed files:', 'cyan'));
    for (const rn of result.renamed || []) {
      if ((result.carriedDescriptions || []).includes(rn.to)) {
        console.log(`     ${rn.from} ${colorize('→', 'dim')} ${rn.to}`);
      }
    }
    console.log('');
  }
}

// 交互式补全：每条无描述文件一轮提问，回车采纳建议、s 跳过、打字给自定义描述。
// readline 走 stdin，管道输入也成立（测试用 spawnSync input 驱动）；遇 EOF 余下全跳过。
async function runCodeMapInteractive(pocketDir, options) {
  const readline = require('readline');
  const preview = updateCodeMap(pocketDir, { diffOnly: true, autoSuggest: true });
  const targets = preview.undescribed || [];

  if (targets.length === 0) {
    // 没有要补的，仍然正常落一次盘（标题行 / 变更清单该更新还是更新）
    const result = updateCodeMap(pocketDir, {});
    printCodeMapChanges(result, { diffOnly: false, autoSuggest: false, applied: false });
    console.log(colorize('  ℹ️  没有待补描述的文件，交互结束。', 'dim'));
    console.log('');
    return;
  }

  // 不能用 rl.question：管道喂入时，一个 chunk 里的多行被 readline 在同一个同步
  // 周期连发，question 的一次性监听器只来得及接第一行，其余静默丢弃。
  // 自己挂持久 'line' 监听 + 队列，ask 先消费队列再等新行；close 时队列空才给 null。
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const lineQueue = [];
  let waitResolve = null;
  let closed = false;
  rl.on('line', (line) => {
    if (waitResolve) { const w = waitResolve; waitResolve = null; w(line); }
    else lineQueue.push(line);
  });
  rl.on('close', () => {
    closed = true;
    if (waitResolve) { const w = waitResolve; waitResolve = null; w(null); }
  });
  const ask = (promptText) => new Promise((resolve) => {
    rl.output.write(promptText);
    if (lineQueue.length > 0) resolve(lineQueue.shift());
    else if (closed) resolve(null);
    else waitResolve = resolve;
  });
  const descOverrides = {};
  let accepted = 0;
  let manual = 0;
  let skipped = 0;
  let eof = false;

  console.log('');
  console.log(colorize(`  📝 code-map interactive — ${targets.length} file(s) need a description`, 'bold'));
  console.log(colorize('     Enter = 接受建议 · s = 跳过 · 直接打字 = 自定义描述 · Ctrl+C = 中止', 'dim'));
  console.log('');

  try {
    for (let i = 0; i < targets.length; i++) {
      const p = targets[i];
      const sug = (preview.suggestions || {})[p];
      console.log(`  ${colorize(`[${i + 1}/${targets.length}]`, 'dim')} ${p}`);
      if (sug) console.log(colorize('     💡 建议: ', 'cyan') + sug.text);
      const hint = sug ? '[Enter 接受 / s 跳过 / 输入描述]' : '[s 跳过 / 输入描述，Enter 等同跳过]';
      const raw = await ask(colorize('     ' + hint + ' > ', 'dim'));
      if (raw === null) { eof = true; skipped += targets.length - i; break; }
      const answer = raw.trim();
      if (answer === '' && sug) {
        descOverrides[p] = sug.text;
        accepted++;
      } else if (answer === '' || answer.toLowerCase() === 's') {
        skipped++;
      } else {
        descOverrides[p] = answer;
        manual++;
      }
    }
  } catch (e) {
    rl.close();
    throw e;
  }
  rl.close();

  const result = updateCodeMap(pocketDir, { descOverrides });
  if (options.json) emitJson(Object.assign({ ok: true }, result, { accepted, manual, skipped }));
  printCodeMapChanges(result, { diffOnly: false, autoSuggest: false, applied: false });
  console.log(colorize(`  📝 交互补全完成：采纳建议 ${accepted} · 手写 ${manual} · 跳过 ${skipped}`, 'green'));
  if (eof) console.log(colorize('  ℹ️  输入已结束，未回答的文件按跳过处理。', 'dim'));
  console.log('');
}

// ============================================================
// 命令：migrate
// ============================================================

function cmdMigrate(options) {
  const pocketDir = ensurePocket(options);

  const dryRun = !!options['dry-run'];
  const targetVersion = options.to;

  // 只列出版本信息
  if (options.list || options['list-only']) {
    const info = listMigrations(pocketDir, targetVersion);
    if (options.json) emitJson(Object.assign({ ok: !info.error }, info), info.error ? 1 : 0);
    console.log('');
    console.log(colorize('  ContextPocket · Migration', 'bold'));
    console.log('  ' + colorize('─'.repeat(40), 'dim'));
    console.log(`  Current version: ${info.currentVersion || colorize('(unknown)', 'yellow')}`);
    console.log(`  Target version: ${info.targetVersion}${typeof options.to === 'string' && /latest|newest/i.test(options.to) ? colorize(' (latest registered)', 'dim') : ''}`);
    console.log(`  Latest registered: ${info.latestVersion}`);
    console.log(`  Status: ${info.isLatest ? colorize('up to date', 'green') : colorize('upgrade available', 'yellow')}`);
    console.log('');

    if (info.error) {
      console.log(colorize('  ⚠️  ' + info.error, 'yellow'));
      console.log('');
      return;
    }

    if (info.path.length > 0 && !info.isLatest) {
      console.log(colorize('  Migration path:', 'bold'));
      for (const step of info.path) {
        console.log(`     ${step.from} → ${step.to}: ${step.name}`);
      }
      console.log('');
    }

    console.log(colorize('  Registered steps:', 'bold'));
    for (const s of info.available) {
      console.log(`     ${s.from} → ${s.to}: ${s.name}`);
    }
    console.log('');
    return;
  }

  try {
    const result = runMigration(pocketDir, {
      to: targetVersion,
      dryRun,
    });

    if (options.json) emitJson(Object.assign({ ok: true }, result));

    console.log('');
    if (result.skipped) {
      console.log(colorize('  ℹ️  Migration skipped:', 'cyan'));
      console.log(`     ${result.reason}`);
      console.log('');
      return;
    }

    if (dryRun) {
      console.log(colorize('  📋 Migration plan (dry-run):', 'bold'));
      console.log(`     From: ${result.fromVersion}`);
      console.log(`     To: ${result.toVersion}`);
      console.log(`     Steps: ${result.planned.length}${result.planned.length > 1 ? ' (multi-hop, all-or-nothing)' : ''}`);
      for (const [i, step] of result.planned.entries()) {
        console.log(`       ${i + 1}. ${step.from} → ${step.to}: ${step.name}`);
      }
      console.log('');
      console.log(colorize('  (dry-run: no files were modified)', 'dim'));
      console.log('');
    } else {
      console.log(colorize('  ✅ Migration complete!', 'green'));
      console.log(`     From: ${result.fromVersion} → To: ${result.toVersion}`);
      console.log(`     Steps executed: ${result.steps.length}`);
      for (const [i, step] of result.steps.entries()) {
        console.log(`       ${i + 1}. ${step.from} → ${step.to}: ${step.name}`);
      }
      console.log(`     Backup: ${result.backupPath}`);
      console.log('');
    }
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

// ============================================================
// 命令：install-hook
// ============================================================

function cmdInstallHook(options) {
  const projectDir = getProjectDir(options);

  try {
    const result = installPreCommitHook(projectDir);
    const pocketPresent = !!findPocketDir(projectDir);

    if (options.json) emitJson({ ok: true, hook: result, pocket: pocketPresent });

    console.log('');
    if (result.action === 'created') {
      console.log(colorize('  ✅ Pre-commit hook installed', 'green'));
    } else if (result.action === 'appended') {
      console.log(colorize('  ✅ Pre-commit hook appended to existing hook', 'green'));
    } else if (result.action === 'upgraded') {
      console.log(colorize('  ✅ Pre-commit hook upgraded (pocket check + sync + verify)', 'green'));
    } else if (result.action === 'already-installed') {
      console.log(colorize('  ℹ️  Pre-commit hook already installed', 'cyan'));
    }
    console.log(`     Hook path: ${result.hookPath}`);
    console.log('');
    console.log('  Before each commit the hook will:');
    console.log('    1. check that a ' + POCKET_DIR_NAME + '/ exists here — if not, it skips (so an');
    console.log('       un-bootstrapped repo never has its commits blocked)');
    console.log('    2. run "context-pocket-quan sync --auto" — auto-record staged files that');
    console.log('       were missed in recent T-blocks (git safety net for agent forgets)');
    console.log('    3. run "context-pocket-quan verify --quiet" — block on errors, allow warnings');
    console.log('');
    if (!pocketPresent) {
      console.log(colorize('  ⚠️  No ' + POCKET_DIR_NAME + '/ in this project yet.', 'yellow'));
      console.log('     The hook is installed but will skip every commit until you run:');
      console.log('       context-pocket-quan bootstrap --dir ' + projectDir);
      console.log('');
    }
    console.log('  Run "context-pocket-quan install-hook" again anytime to upgrade the hook.');
    console.log('');
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

// ============================================================
// 命令：uninstall-hook
// ============================================================

function cmdUninstallHook(options) {
  const projectDir = getProjectDir(options);

  try {
    const result = uninstallPreCommitHook(projectDir);

    if (options.json) emitJson({ ok: true, hook: result });

    console.log('');
    switch (result.action) {
      case 'deleted':
        console.log(colorize('  ✅ Pre-commit hook removed', 'green'));
        break;
      case 'removed-section':
        console.log(colorize('  ✅ ContextPocket section removed from pre-commit hook', 'green'));
        break;
      case 'not-found':
        console.log(colorize('  ℹ️  No pre-commit hook found', 'cyan'));
        break;
      case 'not-installed':
        console.log(colorize('  ℹ️  ContextPocket hook not found in pre-commit', 'cyan'));
        break;
    }
    console.log(`     Hook path: ${result.hookPath}`);
    console.log('');
  } catch (e) {
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('');
    process.exit(1);
  }
}

// ============================================================
// 命令：index — 构建/刷新搜索索引
// ============================================================

function cmdIndex(options) {
  const pocketDir = ensurePocket(options);
  const rebuild = !!options.rebuild;

  const result = buildIndex(pocketDir, { rebuild });

  if (options.json) emitJson(Object.assign({ ok: true }, result));

  console.log('');
  console.log(colorize(`  ✅ Search index ${result.unchanged ? 'already up to date' : result.rebuilt ? 'built' : 'refreshed'}`, 'green'));
  console.log(`     Docs indexed: ${result.docsCount} (T-blocks + ADRs + reqs + prefs)`);
  console.log(`     Terms: ${result.termsCount}`);
  if (!result.rebuilt) {
    console.log(`     Delta: +${result.added} added · ~${result.updated} updated · -${result.removed} removed · ${result.reused} reused`);
    // 增量是否真的生效看这一行：一次 append 只该重分词那 1 篇
    console.log(`     Re-tokenized: ${result.retokenized} of ${result.docsCount} docs`);
  }
  console.log(`     Took: ${result.tookMs}ms`);
  console.log(`     File: ${path.relative(process.cwd(), result.path) || result.path}`);
  console.log('');
  console.log(colorize('  Markdown files remain the single source of truth —', 'dim'));
  console.log(colorize('  the index is a derived cache you can rebuild anytime.', 'dim'));
  console.log('');
}

// ============================================================
// 命令：distill — 旧信息蒸馏
// ============================================================

function cmdDistill(options) {
  const pocketDir = ensurePocket(options);
  const dryRun = !!options['dry-run'];

  const distillFail = (action, code, message) => {
    if (options.json) emitJson({ ok: false, action, code, error: message }, 1);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + message + '\n');
    process.exit(1);
  };

  // ---- 3.9 M3：Distill Candidate 预览 / ChangeSet 提案 / 回滚 ----
  // 只读：未批准不落盘；knowledge.md 不存在时不创建知识层；写回走 ChangeSet。
  if (options.rollback !== undefined) {
    const rollbackFile = options.rollback === true ? '' : String(options.rollback);
    if (!rollbackFile) distillFail('distill-rollback', 'INVALID_OPTION', 'distill: --rollback needs a ChangeSet JSON path');
    let result;
    try {
      const changeSet = JSON.parse(fs.readFileSync(path.resolve(rollbackFile), 'utf8'));
      result = distillCandidates.buildRollbackChangeSet(pocketDir, changeSet);
    } catch (error) {
      distillFail('distill-rollback', error.code || 'INVALID_CHANGESET', error.message);
    }
    let outPath = null;
    if (options.out) {
      outPath = path.resolve(String(options.out));
      fs.writeFileSync(outPath, JSON.stringify(result.changeSet, null, 2) + '\n', 'utf8');
    }
    const payload = Object.assign({ ok: true }, result);
    if (outPath) payload.out = outPath;
    if (options.json) {
      emitJson(payload, 0);
      return;
    }
    console.log('');
    console.log(colorize('  ContextPocket · Distill rollback', 'bold'));
    console.log(`  Reverse ChangeSet ${result.changeSet.id} · ${result.changeSet.changes.length} change(s) · ready: ${result.preview.ready}`);
    for (const status of result.preview.statuses) {
      console.log(`    - ${status.id} · ${status.file} · ${status.status}${status.reason ? ' (' + status.reason + ')' : ''}`);
    }
    console.log('');
    console.log(colorize('  Nothing has been written. Apply with:', 'dim'));
    console.log('    context-pocket-quan review --changeset ' + (outPath || '<file>') +
      ' --apply --approve ' + result.changeSet.changes.map((change) => change.id).join(','));
    console.log('');
    return;
  }

  if (options.candidates) {
    const kindsRaw = textOption(options, 'kinds');
    const kinds = kindsRaw ? kindsRaw.split(',').map((item) => item.trim()).filter(Boolean) : [];
    const limit = options.limit === undefined ? undefined : intOption(options.limit, 20);
    let built;
    try {
      built = distillCandidates.buildDistillCandidates(pocketDir, { kinds, limit });
    } catch (error) {
      distillFail('distill-candidates', error.code || 'INVALID_CANDIDATE', error.message);
    }

    if (options.propose) {
      const hasIndex = options.candidate !== undefined && options.candidate !== true;
      if (hasIndex) {
        const index = intOption(options.candidate, 0);
        const candidate = built.candidates[index - 1];
        if (!candidate) {
          distillFail('distill-propose', 'CANDIDATE_NOT_FOUND',
            'distill: candidate ' + index + ' not found (1..' + built.candidates.length + ')');
        }
        const prepared = distillCandidates.prepareCandidateChangeSet(pocketDir, candidate, { changeId: 'candidate-' + index });
        if (!prepared.ok) distillFail('distill-propose', prepared.code, prepared.message);
        let outPath = null;
        if (options.out) {
          outPath = path.resolve(String(options.out));
          fs.writeFileSync(outPath, JSON.stringify(prepared.changeSet, null, 2) + '\n', 'utf8');
        }
        const payload = {
          ok: true,
          action: 'distill-propose',
          candidateIndex: index,
          baseMemoryDigest: built.baseMemoryDigest,
          knowledgeLayerPresent: built.knowledgeLayerPresent,
          changeSet: prepared.changeSet,
          preview: prepared.preview,
        };
        if (outPath) payload.out = outPath;
        if (options.json) {
          emitJson(payload, 0);
          return;
        }
        console.log('');
        console.log(colorize('  ContextPocket · Distill Candidate ChangeSet', 'bold'));
        console.log(`  ChangeSet ${prepared.changeSet.id} · ${prepared.changeSet.changes.length} change(s) · ready: ${prepared.preview.ready}`);
        for (const status of prepared.preview.statuses) {
          console.log(`    - ${status.id} · ${status.file} · ${status.status}${status.reason ? ' (' + status.reason + ')' : ''}`);
        }
        console.log('');
        console.log(colorize('  Nothing has been written. Apply with:', 'dim'));
        console.log('    context-pocket-quan review --changeset ' + (outPath || '<file>') +
          ' --apply --approve ' + prepared.changeSet.changes.map((change) => change.id).join(','));
        console.log('');
        return;
      }
      if (options.out) {
        distillFail('distill-propose', 'CANDIDATE_REQUIRED',
          'distill: --out with --propose needs --candidate <n> (each candidate has its own ChangeSet)');
      }
      const preparedAll = distillCandidates.prepareCandidateChangeSets(pocketDir, built.candidates);
      if (!preparedAll.ok && preparedAll.code) {
        if (options.json) {
          emitJson({
            ok: false,
            action: 'distill-propose',
            code: preparedAll.code,
            error: preparedAll.message,
            baseMemoryDigest: built.baseMemoryDigest,
            knowledgeLayerPresent: built.knowledgeLayerPresent,
            candidates: built.candidates,
            proposals: [],
          }, 1);
          return;
        }
        console.error(colorize('\n  ❌ Error:', 'red') + ' ' + preparedAll.message + '\n');
        process.exit(1);
      }
      const payload = {
        ok: true,
        action: 'distill-propose',
        baseMemoryDigest: built.baseMemoryDigest,
        knowledgeLayerPresent: built.knowledgeLayerPresent,
        proposals: preparedAll.proposals,
      };
      if (options.json) {
        emitJson(payload, 0);
        return;
      }
      console.log('');
      console.log(colorize('  ContextPocket · Distill Candidate proposals', 'bold'));
      console.log(`  ${preparedAll.proposals.length} candidate(s) · nothing has been written`);
      for (const proposal of preparedAll.proposals) {
        const ready = proposal.ok ? 'ready: ' + proposal.preview.ready : proposal.code;
        console.log(`    ${proposal.index}. [${proposal.kind} · ${proposal.proposedStatus}] ${proposal.title}`);
        console.log(`       ChangeSet ${proposal.changeSet ? proposal.changeSet.id : '-'} · ${ready}`);
      }
      console.log('');
      console.log(colorize('  Pick one and save its ChangeSet with --candidate <n> --out <file>, then apply via review --changeset.', 'dim'));
      console.log('');
      return;
    }

    let outPath = null;
    if (options.out) {
      outPath = path.resolve(String(options.out));
      fs.writeFileSync(outPath, JSON.stringify({
        schema: distillCandidates.CANDIDATE_SCHEMA,
        baseMemoryDigest: built.baseMemoryDigest,
        candidates: built.candidates,
      }, null, 2) + '\n', 'utf8');
    }
    const payload = {
      ok: true,
      action: 'distill-candidates',
      baseMemoryDigest: built.baseMemoryDigest,
      knowledgeLayerPresent: built.knowledgeLayerPresent,
      candidates: built.candidates,
    };
    if (outPath) payload.out = outPath;
    if (options.json) {
      emitJson(payload, 0);
      return;
    }
    console.log('');
    console.log(colorize('  ContextPocket · Distill Candidates (distill-candidate/v1)', 'bold'));
    console.log(`  ${built.candidates.length} candidate(s) · knowledge layer: ${built.knowledgeLayerPresent ? 'present' : 'absent (never created automatically)'}`);
    for (let index = 0; index < built.candidates.length; index++) {
      const candidate = built.candidates[index];
      console.log(`    ${index + 1}. [${candidate.kind} · ${candidate.proposedStatus}] ${candidate.title}`);
      console.log(`       supports: ${candidate.supports.join(', ') || '-'} · sources: ${candidate.sources.length} anchor(s)`);
    }
    console.log('');
    console.log(colorize('  Preview a ChangeSet with: distill --candidates --propose --candidate <n> [--out <file>]', 'dim'));
    console.log('');
    return;
  }

  // --recent-keep 曾被 --help 承诺但从未传给 distill()，所以永远只用 config.recent_keep
  const recentKeep = options['recent-keep'] === undefined
    ? undefined
    : intOption(options['recent-keep'], undefined);

  const knowledge = !!options.knowledge || !!options.apply;
  const apply = !!options.apply && !dryRun;
  const activate = !!options.activate;
  if (activate && !apply) {
    failJson(options, 'distill: --activate requires --apply');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --activate requires --apply\n');
    process.exit(1);
  }
  const kindsRaw = textOption(options, 'kinds');
  const kinds = kindsRaw ? kindsRaw.split(',').map((item) => item.trim()).filter(Boolean) : [];
  const minSources = intOption(options['min-sources'], 1);

  const result = distill(pocketDir, {
    dryRun,
    recentKeep,
    knowledge,
    apply,
    activate,
    kinds,
    minSources,
  });

  if (options.json) {
    // 报"生效的那个数"而不是"旗标给没给"：没给 --recent-keep 时用的是 config.recent_keep，
    // 报 null 会让人以为窗口没生效（判据一直是对的，只是这个数字会骗人）
    emitJson(Object.assign({ ok: true }, result));
  }

  console.log('');
  if (result.nothing) {
    console.log(colorize('  ℹ️  Nothing to distill yet:', 'cyan'));
    console.log('     No log-archive.md and no old turns in log.md.');
    console.log('     Distill becomes useful once archiving has moved old T-blocks out (context-pocket-quan archive).');
    console.log('');
    return;
  }

  console.log(colorize(`  📦 Distill scan: T${result.tRange.min}–T${result.tRange.max} (${result.scannedBlocks} blocks)`, 'bold'));
  console.log('  ' + colorize('─'.repeat(40), 'dim'));
  console.log(`     Candidate decisions  (→ decisions.md):  ${result.candidates.decisions.length}`);
  console.log(`     Candidate pitfalls   (→ state.md):      ${result.candidates.pitfalls.length}`);
  console.log(`     Candidate preferences(→ preferences.md):${result.candidates.preferences.length}`);
  console.log(`     Open ❓ in archive   (→ confirm):       ${result.candidates.uncertain.length}`);
  if (result.knowledge) {
    console.log(`     Knowledge candidates (→ knowledge.md):  ${result.knowledge.candidates.length}`);
  }

  if (dryRun) {
    console.log('');
    console.log(colorize('  (dry-run: no report or knowledge file written — rerun without --dry-run)', 'dim'));
    console.log('');
    return;
  }

  console.log('');
  console.log(colorize('  ✅ Digest report generated', 'green'));
  console.log(`     File: ContextPocket/${path.basename(result.outFile)}`);
  if (result.knowledge && result.knowledge.promotion && result.knowledge.promotion.applied) {
    const p = result.knowledge.promotion;
    console.log(colorize('  ✅ Knowledge written', 'green')
      + `: +${p.added} / ~${p.updated} / active ${p.activated} → ContextPocket/knowledge.md`);
    if (p.missingSources.length > 0) {
      console.log(colorize(`     ⚠️  ${p.missingSources.length} source(s) not found; those candidates stayed draft.`, 'yellow'));
    }
  } else if (result.knowledge) {
    console.log(colorize('  ℹ️  Knowledge candidates are report-only. Re-run with --apply to write knowledge.md.', 'dim'));
  }
  console.log('');
  console.log('  Next: review the report, merge still-valid items into the living docs');
  console.log('  (decisions.md / state.md / preferences.md) with their T references,');
  console.log('  then delete the report. In agent mode, just ask for a digest of the old turns.');
  console.log('');
}

// ============================================================
// 命令：import — 历史会话导入
// ============================================================

function cmdImport(options) {
  const pocketDir = ensurePocket(options);
  const dryRun = !!options['dry-run'];
  const limit = intOption(options.limit, 100);
  const truncate = intOption(options.truncate, 400);

  if (options.from === 'workbuddy' || options.source === 'workbuddy') {
    const result = importWorkbuddyMemory(pocketDir, {
      file: filePathOption(options),
      dir: textOption(options, 'memory-dir') || textOption(options, 'source-dir'),
      date: textOption(options, 'date'),
      limit,
      truncate,
      dryRun,
      projectRoot: options.dir || process.cwd(),
    });
    if (options.json) emitJson(result, result.ok ? 0 : 1);
    if (!result.ok) {
      console.error(colorize('\n  ❌ Error:', 'red') + ' [' + (result.code || 'IMPORT_FAILED') + '] ' + (result.reason || 'workbuddy import failed'));
      console.error('');
      process.exit(1);
    }
    console.log('');
    console.log(colorize('  ' + (result.dryRun ? '📋 WorkBuddy memory import plan (dry-run)' : '✅ WorkBuddy memory imported'), 'bold'));
    console.log(`     Source: ${result.source} (${(result.files || []).join(', ') || 'no matching files'})`);
    console.log(`     ${result.dryRun ? 'Planned' : 'Imported'}: ${result.dryRun ? result.plannedTurns : result.imported} · skipped duplicates: ${result.skippedDuplicates}`);
    if (result.tStart !== null && result.tStart !== undefined) console.log(`     T${result.tStart}–T${result.tEnd} (tagged [workbuddy-memory])`);
    console.log('');
    return;
  }

  // 会话文件路径有三种写法（--file / --file-path / -f）。缺值时在 CLI 层就说清楚，
  // 不等 lib/importer.js 抛出那句只认 `--file` 的错误 —— 猜对别名的人不该被告知"你只能用 --file"。
  const sessionFile = filePathOption(options);
  if (!sessionFile) {
    failJson(options, 'session file is required. Usage: context-pocket-quan import --file <session.jsonl> (also --file-path <p>, -f <p>)');
    console.error(colorize('\n  ❌ Error:', 'red') + ' session file is required');
    console.error('     Usage: context-pocket-quan import --file <session.jsonl> [options]');
    console.error('     (also accepted: --file-path <p>, -f <p> — same as MCP filePath)\n');
    process.exit(1);
  }

  const result = importSession(pocketDir, {
    file: sessionFile,
    source: options.source || 'auto',
    limit,
    truncate,
    dryRun,
  });

  if (options.json) emitJson(Object.assign({ ok: true }, result));

  console.log('');
  if (result.dryRun) {
    console.log(colorize(`  📋 Import plan (dry-run): ${result.plannedTurns} turn(s) from ${result.source} session`, 'bold'));
    for (const p of result.preview) {
      console.log(`     ${p.ts ? colorize('[' + p.ts + ']', 'dim') : ''} ${p.gist}`);
    }
    console.log('');
    console.log(colorize('  (dry-run: nothing written — rerun without --dry-run to import)', 'dim'));
    console.log('');
    return;
  }

  if (result.imported === 0) {
    console.log(colorize('  ℹ️  No importable turns found in this session file.', 'cyan'));
    console.log('     Supported: claude-code / codex session JSONL (source auto-detected).');
    console.log('');
    return;
  }

  console.log(colorize('  ✅ Session imported', 'green'));
  console.log(`     Source: ${result.source}`);
  console.log(`     Turns:  ${result.imported} (T${result.tStart}–T${result.tEnd}, tagged [imported])`);
  console.log('');
  console.log('  Imported blocks are conversation backfill — skim them with');
  console.log('  "context-pocket-quan recall" and enrich gists where needed.');
  console.log('');
}

// ============================================================
// 命令：merge — 合并另一个口袋（跨机器 / 多 Agent）
// ============================================================

function cmdMergeReport(options, positional) {
  const pocketDir = ensurePocket(options);
  const mergeReview = require('../lib/merge-review');
  const applyId = positional && positional[1] ? String(positional[1]).trim() : null;

  if (options.apply) {
    if (!applyId) {
      failJson(options, '--apply needs a review id. Usage: context-pocket-quan merge report --apply <id>');
      console.error(colorize('\n  ❌ Error:', 'red') + ' --apply needs a review id');
      console.error('     Usage: context-pocket-quan merge report --apply merge-<date>#<n>');
      console.error('     Run "context-pocket-quan merge report" to list ids\n');
      process.exit(1);
    }

    const result = mergeReview.applyReview(pocketDir, applyId);
    if (options.json) {
      // emitJson 会立即退出，必须在这里就带上退出码，否则失败的 apply 会以 0 退出
      emitJson(Object.assign({ ok: result.ok }, result), result.ok ? 0 : 1);
      return;
    }
    if (!result.ok) {
      console.error(colorize('\n  ❌ Error:', 'red') + ' ' + result.error + '\n');
      process.exitCode = 1;
      return;
    }
    if (result.alreadyApplied) {
      console.log('');
      console.log(colorize(`  ℹ️  ${result.review.id} was already applied at ${result.review.appliedAt}.`, 'cyan'));
      console.log('');
      return;
    }

    console.log('');
    console.log(colorize(`  ✅ Merge review applied: ${result.review.id}`, 'green'));
    console.log(`     Applied: ${result.applied.length} · Skipped: ${result.skipped.length}`);
    for (const item of result.applied) {
      if (item.type === 'requirement') console.log(`     - R${String(item.id).replace(/^R/, '')}: ${item.from} → ${item.to}`);
      else if (item.type === 'preference') console.log(`     - ${item.key}: ${item.from} → ${item.to}`);
      else if (item.type === 'code-map') console.log(`     - ${item.path} → ${item.description}`);
      else console.log(`     - state ${item.kind}: ${item.text}`);
    }
    for (const item of result.skipped) {
      const what = item.type === 'requirement' ? item.id
        : item.type === 'preference' ? item.key
          : item.type === 'state' ? 'state ' + item.kind
            : item.type === 'code-map' ? 'code-map ' + (item.path || (item.count + ' item(s)'))
              : item.type;
      console.log(colorize(`     ↳ skipped ${what}: ${item.reason}`, 'dim'));
    }
    console.log('');
    return;
  }

  const requested = textOption(options, 'file');

  if (requested) {
    const name = path.basename(requested);
    const filePath = path.join(pocketDir, name);
    if (!/^merge-.*\.md$/.test(name) || !fs.existsSync(filePath)) {
      failJson(options, 'merge report not found: ' + name);
      console.error(colorize('\n  ❌ Error:', 'red') + ' merge report not found: ' + name + '\n');
      process.exit(1);
    }
    const content = fs.readFileSync(filePath, 'utf-8');
    if (options.json) emitJson({ ok: true, file: name, path: filePath, content });
    else console.log('\n' + content.replace(/\n*$/, '\n'));
    return;
  }

  const reports = fs.readdirSync(pocketDir)
    .filter((name) => /^merge-.*\.md$/.test(name))
    .sort()
    .map((name) => {
      const filePath = path.join(pocketDir, name);
      const stat = fs.statSync(filePath);
      return { file: name, path: filePath, bytes: stat.size, modifiedAt: stat.mtime.toISOString() };
    });
  const reviews = mergeReview.listReviews(pocketDir);

  if (options.json) {
    emitJson({ ok: true, pocketDir, count: reports.length, reports, reviewCount: reviews.length, reviews });
    return;
  }

  console.log('');
  console.log(colorize(`  Merge reviews · ${reviews.length}`, 'bold'));
  console.log('  ' + colorize('─'.repeat(50), 'dim'));
  if (reviews.length === 0) {
    console.log('  (none — merge a pocket first; sidecars arrive with 3.0 merges)');
  } else {
    for (const r of reviews) {
      const state = r.appliedAt
        ? `applied ${r.appliedAt.slice(0, 10)} · skipped ${r.skippedCount}`
        : `pending ${r.pending}${r.manual ? ' · manual ' + r.manual : ''}`;
      console.log(`  ${colorize(r.id, 'cyan')} · ${state}`);
      console.log(colorize(`    from ${r.source.pocketDir}`, 'dim'));
    }
    console.log('');
    console.log(colorize('  Apply one with: context-pocket-quan merge report --apply <id>', 'dim'));
  }

  console.log('');
  console.log(colorize(`  Merge report files · ${reports.length}`, 'bold'));
  console.log('  ' + colorize('─'.repeat(50), 'dim'));
  if (reports.length === 0) {
    console.log('  (none — run "context-pocket-quan merge --from <pocket>" first)');
  } else {
    for (const r of reports) {
      console.log(`  ${colorize(r.file, 'cyan')} · ${r.bytes} B · ${r.modifiedAt.slice(0, 10)}`);
    }
    console.log('');
    console.log(colorize('  Review one with: context-pocket-quan merge report --file <name>', 'dim'));
  }
  console.log('');
}

function cmdMerge(options, positional) {
  if (positional && positional[0] === 'report') {
    return cmdMergeReport(options, positional);
  }

  const pocketDir = ensurePocket(options);
  const dryRun = !!options['dry-run'];
  const from = textOption(options, 'from');

  if (!from) {
    failJson(options, '--from is required. Usage: context-pocket-quan merge --from <pocketDir> [--dry-run] [--include-archive]');
    console.error(colorize('\n  ❌ Error:', 'red') + ' --from is required');
    console.error('     Usage: context-pocket-quan merge --from <other>/ContextPocket [--dry-run] [--include-archive]');
    console.error('     Example: context-pocket-quan merge --from ../other-clone/ContextPocket\n');
    process.exit(1);
  }

  let result;
  try {
    const mergePocket = require('../lib/merge').mergePocket;
    result = mergePocket(pocketDir, {
      from,
      dryRun,
      includeArchive: !!options['include-archive'],
      planId: textOption(options, 'plan-id'),
      baseSnapshotHash: textOption(options, 'base-snapshot-hash'),
      approved: textOption(options, 'approve') === textOption(options, 'plan-id'),
    });
  } catch (e) {
    failJson(options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message + '\n');
    process.exit(1);
  }

  if (options.json) {
    // emitJson 会立即退出，必须在这里就带上退出码，否则被拒绝的合并会以 0 退出
    emitJson(Object.assign({ ok: !!result.ok }, result), result.ok ? 0 : 1);
  }

  if (!result.ok) {
    console.error(colorize('\n  ❌ Merge failed:', 'red') + ' ' + result.error);
    if (result.rolledBack) console.error(colorize('     Rolled back — target pocket was not changed.', 'dim'));
    console.error('');
    process.exitCode = 1;
    return;
  }

  console.log('');
  if (result.alreadyMerged) {
    console.log(colorize('  ℹ️  Nothing new — this source is already merged.', 'cyan'));
    if (result.turns.archivedSkipped > 0) {
      console.log(colorize(`     ${result.turns.archivedSkipped} archived turn(s) were skipped; add --include-archive to merge them.`, 'dim'));
    }
    if (result.docs.reqStatusConflicts.length > 0 || result.docs.prefConflicts.length > 0) {
      console.log(colorize(`     Conflicts: ${result.docs.reqStatusConflicts.length} requirement(s), ${result.docs.prefConflicts.length} preference(s) — target kept`, 'yellow'));
    }
  } else {
    console.log(colorize(
      dryRun ? '  📋 Merge plan (dry-run)' : '  ✅ Pocket merged',
      dryRun ? 'bold' : 'green'
    ));
    console.log(`     Source: ${result.source.pocketDir} (${result.source.version}, latest T${result.source.latestT})`);
    console.log(`     Turns:  ${result.turns.added} added · ${result.turns.duplicates} already present · ${result.turns.fixesAdded} fix block(s)`);
    if (result.newTIds.length > 0) {
      console.log(`     New T:  T${result.newTIds[0]}–T${result.newTIds[result.newTIds.length - 1]}`);
    }
    console.log(`     Docs:   ADR +${result.docs.adrsAdded} · R +${result.docs.reqsAdded} · 🔒 +${result.docs.absoluteAdded} · prefs +${result.docs.prefsAdded}`);
    if (result.docs.reqStatusConflicts.length > 0 || result.docs.prefConflicts.length > 0) {
      console.log(colorize(`     Conflicts: ${result.docs.reqStatusConflicts.length} requirement(s), ${result.docs.prefConflicts.length} preference(s) — target kept`, 'yellow'));
    }
    if (result.attachments.copied.length > 0) {
      console.log(`     Attachments: ${result.attachments.copied.length} copied`);
    }
    if (result.turns.archivedSkipped > 0) {
      console.log(colorize(`     Archive: ${result.turns.archivedSkipped} turn(s) skipped (use --include-archive)`, 'dim'));
    }
    if (dryRun) {
      console.log(colorize('     (dry-run: nothing written)', 'dim'));
    } else {
      console.log(`     Report: ${result.reportPath}`);
      if (result.reviewId) {
        console.log(`     Review: ${result.reviewId} (${result.reviewPending} pending) — apply with "context-pocket-quan merge report --apply ${result.reviewId}"`);
      }
      console.log(`     Verify: ${result.verifyAfter.errorCount} error(s), ${result.verifyAfter.warningCount} warning(s)`);
    }
  }
  console.log('');
}

// ============================================================
// 命令：hub — 用户级跨项目注册表 + 只读检索 + 全局偏好
// ============================================================

function cmdHub(options, positional) {
  const action = positional[0] || 'list';

  // hub pref — 全局偏好
  if (action === 'pref' || action === 'prefs') {
    if (options.list || (!options.key && positional[1] === 'list')) {
      const prefs = getGlobalPref();
      const entries = Object.entries(prefs || {});
      if (options.json) {
        emitJson({ ok: true, hubFile: getHubFile(), count: entries.length, preferences: prefs || {} });
      }
      console.log('');
      console.log(colorize(`  Global preferences · ${getHubFile()}`, 'bold'));
      console.log('  ' + colorize('─'.repeat(40), 'dim'));
      if (entries.length === 0) {
        console.log('  (none — set with: context-pocket-quan hub pref --key "k" --value "v")');
      } else {
        for (const [k, v] of entries) {
          console.log(`  ${colorize(k, 'cyan')}: ${v}`);
        }
      }
      console.log('');
      return;
    }

    if (missingValue(options, 'key')) {
      failJson(options, '--key is required (or --list for all global preferences)');
      console.error(colorize('\n  ❌ Error:', 'red') + ' --key is required');
      console.error('     Usage: context-pocket-quan hub pref --key "<k>" --value "<v>"   (set)');
      console.error('            context-pocket-quan hub pref --key "<k>"                 (get)');
      console.error('            context-pocket-quan hub pref --list                      (all)\n');
      process.exit(1);
    }

    // `--value` 给了却没带值：既不是"设值"，也不能悄悄当成"取值"——那会让人以为写进去了。
    // 直接判错，hub.json 一个字节都不动。
    const prefValue = textOption(options, 'value');
    if (options.value !== undefined && prefValue === undefined) {
      failJson(options, '--value was given without a value — nothing was stored');
      console.error(colorize('\n  ❌ Error:', 'red') + ' --value needs a value');
      console.error('     Usage: context-pocket-quan hub pref --key "<k>" --value "<v>"');
      console.error('            (no value written — use "hub pref --key \\"<k>\\"" to read it)\n');
      process.exit(1);
    }

    if (prefValue === undefined) {
      const v = getGlobalPref(options.key);
      if (options.json) {
        emitJson({ ok: true, key: options.key, value: v, found: v !== null && v !== undefined });
      }
      console.log('');
      console.log(v === null
        ? colorize(`  (no global pref "${options.key}")`, 'dim')
        : `  ${options.key}: ${v}`);
      console.log('');
      return;
    }

    const r = setGlobalPref(options.key, prefValue);
    if (options.json) {
      emitJson({ ok: true, key: options.key, value: prefValue, isNew: !!r.isNew, hubFile: getHubFile() });
    }
    console.log('');
    console.log(colorize(`  ✅ Global preference ${r.isNew ? 'added' : 'updated'}:`, 'green'));
    console.log(`     ${options.key}: ${prefValue}`);
    console.log(`     Stored in: ${getHubFile()}`);
    console.log('');
    return;
  }

  // hub merge — 按 hub 注册名选源，省去手敲路径
  if (action === 'merge') {
    const query = positional.slice(1).join(' ').trim();
    if (!query) {
      failJson(options, 'project name is required. Usage: context-pocket-quan hub merge <project-name> [--dry-run]');
      console.error(colorize('\n  ❌ Error:', 'red') + ' project name is required');
      console.error('     Usage: context-pocket-quan hub merge <project-name> [--dry-run] [--include-archive]');
      console.error('     Run "context-pocket-quan hub list" to see registered names\n');
      process.exit(1);
    }

    const matches = findProjects(query);

    if (matches.length === 0) {
      failJson(options, 'no registered project matches "' + query + '"');
      console.error(colorize('\n  ❌ Error:', 'red') + ` no registered project matches "${query}"`);
      const available = listProjects().map(({ key, project }) => project.name || path.basename(key));
      console.error('     Registered: ' + (available.length > 0 ? available.join(', ') : '(none)') + '\n');
      process.exit(1);
    }
    if (matches.length > 1) {
      failJson(options, 'project name "' + query + '" is ambiguous');
      console.error(colorize('\n  ❌ Error:', 'red') + ` project name "${query}" is ambiguous`);
      for (const { key, project } of matches) console.error('     ' + (project.name || '?') + '  ' + key);
      console.error('     Use the full path as the name to disambiguate\n');
      process.exit(1);
    }

    const sourceRoot = matches[0].key;
    if (!fs.existsSync(path.join(sourceRoot, 'ContextPocket', 'log.md'))) {
      failJson(options, 'registered project has no readable ContextPocket/log.md: ' + sourceRoot);
      console.error(colorize('\n  ❌ Error:', 'red') + ' registered project has no readable ContextPocket/log.md');
      console.error('     ' + sourceRoot + '\n');
      process.exit(1);
    }

    return cmdMerge(Object.assign({}, options, { from: sourceRoot }));
  }

  // hub search — 跨项目只读检索
  if (action === 'search') {
    const keyword = positional.slice(1).join(' ').trim();
    if (!keyword) {
      failJson(options, 'keyword is required. Usage: context-pocket-quan hub search <keyword> [--limit <n>]');
      console.error(colorize('\n  ❌ Error:', 'red') + ' keyword is required');
      console.error('     Usage: context-pocket-quan hub search <keyword> [--limit <n>]');
      console.error('     Example: context-pocket-quan hub search "token refresh"\n');
      process.exit(1);
    }

    const data = searchProjects(keyword, { limit: options.limit });
    if (options.json) {
      emitJson(data);
      return;
    }

    console.log('');
    console.log(colorize(`  Hub search: "${data.keyword}"`, 'bold'));
    const shown = data.count < data.total
      ? colorize(` · showing ${data.count}`, 'dim')
      : '';
    console.log(`  ${data.matched} of ${data.projects} project(s) matched · ${data.total} match${data.total !== 1 ? 'es' : ''}${shown}`);
    console.log('  ' + colorize('─'.repeat(40), 'dim'));

    if (data.projects === 0) {
      console.log('  (no projects registered — run "context-pocket-quan bootstrap" in a project)');
    } else if (data.results.length === 0) {
      console.log('  (no matches)');
    } else {
      for (const g of data.results) {
        const active = (g.lastActiveAt || '').slice(0, 10) || '?';
        console.log('');
        console.log(`  ▸ ${colorize(g.name, 'bold')} · ${colorize('T' + g.latestT, 'cyan')} · last active ${active} · ${g.count}/${g.total}`);
        console.log(colorize(`    ${g.key}`, 'dim'));
        for (const r of g.rows) {
          for (const line of formatSearchHitLines(r, { indent: '    ', highlightIndent: '       ' })) {
            console.log(line);
          }
        }
        if (g.hasMore) {
          console.log(colorize(`       ↳ ${g.total - g.count} more — context-pocket-quan search "${data.keyword}" --dir "${g.key}"`, 'dim'));
        }
      }
    }

    if (data.skipped.length > 0) {
      const parts = data.skipped.map((s) => {
        const why = s.reason === 'missing-pocket' ? 'missing pocket'
          : s.reason === 'isolated' ? 'isolated'
          : 'unreadable';
        return `${s.name} (${why})`;
      });
      console.log('');
      console.log(colorize(`  ↳ skipped: ${parts.join(', ')}`, 'dim'));
    }
    console.log('');
    return;
  }

  // hub remove — 从注册表移除项目
  if (action === 'remove' || action === 'rm') {
    const projectDir = getProjectDir(options);
    const removed = removeProject(projectDir);
    if (options.json) {
      emitJson({ ok: true, action: 'remove', projectDir, removed: !!removed });
    }
    console.log('');
    console.log(removed
      ? colorize(`  ✅ Removed from hub: ${projectDir}`, 'green')
      : colorize(`  ℹ️  Not registered in hub: ${projectDir}`, 'cyan'));
    console.log(colorize('  (project ContextPocket/ data untouched)', 'dim'));
    console.log('');
    return;
  }

  // hub list（默认）
  const projects = listProjects();
  if (options.json) {
    emitJson({
      ok: true,
      hubDir: getHubDir(),
      count: projects.length,
      projects: projects.map(({ key, project }) => Object.assign({ key }, project)),
    });
  }
  console.log('');
  console.log(colorize(`  ContextPocket Hub · ${projects.length} project(s) · ${getHubDir()}`, 'bold'));
  console.log('  ' + colorize('─'.repeat(60), 'dim'));
  if (projects.length === 0) {
    console.log('  (no projects registered — run "context-pocket-quan bootstrap" in a project)');
  } else {
    for (const { key, project } of projects) {
      const active = (project.lastActiveAt || '').slice(0, 10);
      console.log(`  ${colorize(project.name || '?', 'bold')}  ${colorize('T' + (project.latestT || 0), 'cyan')} · ${project.projectType || '?'} · last active ${active}`);
      console.log(colorize(`    ${key}`, 'dim'));
    }
  }
  console.log('');
  console.log(colorize('  Multi-machine: point CONTEXTPOCKET_HOME at a synced folder (cloud drive / git repo),', 'dim'));
  console.log(colorize('  or commit ContextPocket/ per project (config gitignore: false).', 'dim'));
  console.log('');
}

// ============================================================
// 主入口
// ============================================================

function main() {
  const args = parseArgs(process.argv);
  const cmd = args.command || 'help';
  const sub = args.subcommand;

  // 版本内模式：solo（默认，人驱动）/ agent（Agent 驱动，不提问、不上色）。
  // 模式值非法时直接退 1，不把拼写错误悄悄当成默认值。
  let editionMode;
  try {
    editionMode = resolveEditionMode(args.options);
  } catch (e) {
    failJson(args.options, e.message);
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + e.message);
    console.error('     Usage: context-pocket-quan <command> --edition-mode <solo|agent>\n');
    process.exit(1);
  }
  args.options.__editionMode = editionMode;
  if (editionMode === 'agent') process.env.NO_COLOR = '1';

  // version —— 放在 help 分支之前：只写 `context-pocket-quan --version` 时 command 是空的，
  // 会掉进默认 help，用户要的号码被整页帮助盖掉（1.1.0 之前的实际行为）。
  if (cmd === 'version' || args.options.version || args.options.v) {
    cmdVersion(args.options);
    return;
  }

  // help
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    cmdHelp(args.options, args.positional);
    return;
  }

  // 隔离开关：在碰任何口袋文件之前统一拦下，读写都不放行。
  // status 是唯一例外，但它只报隔离状态本身，一个字节的历史都不读。
  // 检测目标与命令一致：--dir 指向哪个项目就查哪个，而不是只看进程 cwd，
  // 否则 `recall --dir <被隔离的项目>` 会从别处 cwd 绕过这道门读到历史。
  const isolate = require('../lib/isolate');
  const isoProjectDir = getProjectDir(args.options);
  const isoState = isolate.detectIsolation({ cwd: isoProjectDir, pocketDir: findPocketDir(isoProjectDir) });
  if (isoState.isolated) {
    if (cmd === 'status') {
      if (args.options.json) emitJson(isolate.isolatedStatusPayload(isoState));
      console.log('\n  ⛔ ISOLATED (' + isoState.source + ') — ' + isoState.reason + '\n');
      return;
    }
    if (args.options.json) emitJson(isolate.isolatedPayload(isoState, cmd), 1);
    console.log('\n  ⛔ ' + isolate.isolationMessage(isoState, cmd) + '\n');
    process.exitCode = 1;
    return;
  }

  // bootstrap
  if (cmd === 'bootstrap') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('bootstrap'));
      return;
    }
    cmdBootstrap(args.options);
    return;
  }

  // verify
  if (cmd === 'verify') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('verify'));
      return;
    }
    cmdVerify(args.options);
    return;
  }

  if (cmd === 'review') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('review'));
      return;
    }
    cmdReview(args.options);
    return;
  }

  // sync
  if (cmd === 'sync') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('sync'));
      return;
    }
    cmdSync(args.options);
    return;
  }

  // status
  if (cmd === 'status') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('status'));
      return;
    }
    cmdStatus(args.options);
    return;
  }

  // recall
  if (cmd === 'recall') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('recall'));
      return;
    }
    cmdRecall(args.options, args.positional);
    return;
  }

  // diff
  if (cmd === 'diff') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('diff'));
      return;
    }
    cmdDiff(args.options, args.positional);
    return;
  }

  // search
  if (cmd === 'search') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('search'));
      return;
    }
    cmdSearch(args.options, args.positional);
    return;
  }

  // pack — 生成带来源引用的任务上下文，不写回 Pocket
  if (cmd === 'pack') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('pack'));
      return;
    }
    cmdPack(args.options, args.positional);
    return;
  }

  // frame — Context Compiler 帧查看 / 校验 / 审计 / 证书
  if (cmd === 'frame') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('frame'));
      return;
    }
    cmdFrame(args.options, sub, args.positional);
    return;
  }

  // session — 显式 checkpoint、只读 resume 与连续性校验
  if (cmd === 'session') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('session'));
      return;
    }
    cmdSession(args.options, sub, args.positional);
    return;
  }

  // agent — 子智能体协作：分片日志、能力令牌与合并内核（4.0 M3）
  if (cmd === 'agent') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('agent'));
      return;
    }
    cmdAgent(args.options, sub, args.positional);
    return;
  }

  // why — 反向检索：哪些 T-block 提到这个文件
  if (cmd === 'why') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('why'));
      return;
    }
    cmdWhy(args.options, args.positional);
    return;
  }

  // check-conflicts
  if (cmd === 'check-conflicts') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('check-conflicts'));
      return;
    }
    cmdCheckConflicts(args.options);
    return;
  }

  // preflight — 开工前门禁：工作树 + 质量 + 契约（同一次采集）
  if (cmd === 'preflight') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('preflight'));
      return;
    }
    cmdPreflight(args.options, args.positional);
    return;
  }

  // contract verify — 校验 .ctxpack.md 内嵌回执是否仍然成立
  if (cmd === 'contract' && sub === 'verify') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('contract verify'));
      return;
    }
    cmdContractVerify(args.options, args.positional);
    return;
  }

  // proof — Exchange Fabric 证明包导出 / 离线验证 / 隔离导入 / 人工提升（4.0 M5）
  if (cmd === 'proof') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('proof'));
      return;
    }
    cmdProof(args.options, sub, args.positional);
    return;
  }

  // graph — 派生关联图（查看 / rebuild / verify）
  if (cmd === 'graph') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('graph'));
      return;
    }
    cmdGraph(args.options, args.subcommand, args.positional);
    return;
  }

  // policy — evaluate declarative project rules (read-only)
  if (cmd === 'policy') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('policy'));
      return;
    }
    cmdPolicy(args.options, args.positional);
    return;
  }

  // scenario — compare contract results on isolated pocket copies (read-only)
  if (cmd === 'scenario') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('scenario'));
      return;
    }
    cmdScenario(args.options, args.positional);
    return;
  }

  // memory-diagnostics — report integrity findings and optional proposals
  if (cmd === 'memory-diagnostics') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('memory-diagnostics'));
      return;
    }
    cmdMemoryDiagnostics(args.options);
    return;
  }

  // intent — 轻量多写者意图账本
  if (cmd === 'intent') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('intent'));
      return;
    }
    const pocketDir = ensurePocket(args.options);
    if (sub === 'open') {
      const files = toList(args.options.file).length ? toList(args.options.file) : (args.positional || []);
      const result = intentLedger.openIntent(pocketDir, {
        claimId: args.options.claim || null,
        author: args.options.author || 'unknown',
        files,
        baseSnapshotId: args.options['base-snapshot'] || null,
        ttlMinutes: args.options.ttl === undefined ? 30 : Number(args.options.ttl),
      });
      if (args.options.json) emitJson(result, result.ok ? 0 : 1);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (sub === 'close') {
      const result = intentLedger.closeIntent(pocketDir, args.positional[0]);
      if (args.options.json) emitJson(result, result.ok ? 0 : 1);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    if (sub === 'list' || sub === null) {
      const result = intentLedger.listIntents(pocketDir);
      if (args.options.json) emitJson(result, 0);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
  }

  // log append
  if (cmd === 'log' && sub === 'append') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('log append'));
      return;
    }
    cmdLogAppend(args.options);
    return;
  }

  // log amend
  if (cmd === 'log' && sub === 'amend') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('log amend'));
      return;
    }
    cmdLogAmend(args.options, args.positional);
    return;
  }

  // absolute add
  if (cmd === 'absolute' && sub === 'add') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('absolute add'));
      return;
    }
    cmdAbsoluteAdd(args.options, args.positional);
    return;
  }

  // req add
  if (cmd === 'req' && sub === 'add') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('req add'));
      return;
    }
    cmdReqAdd(args.options, args.positional);
    return;
  }

  // decision add
  if (cmd === 'decision' && sub === 'add') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('decision add'));
      return;
    }
    cmdDecisionAdd(args.options);
    return;
  }

  // handoff
  if (cmd === 'handoff') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('handoff'));
      return;
    }
    cmdHandoff(args.options);
    return;
  }

  // archive
  if (cmd === 'archive') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('archive'));
      return;
    }
    cmdArchive(args.options);
    return;
  }

  // repair
  if (cmd === 'repair') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('repair'));
      return;
    }
    cmdRepair(args.options);
    return;
  }

  // state update
  if (cmd === 'state' && sub === 'update') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('state update'));
      return;
    }
    cmdStateUpdate(args.options);
    return;
  }

  // preferences update (also support "prefs" alias)
  if ((cmd === 'preferences' || cmd === 'prefs') && sub === 'update') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('preferences update'));
      return;
    }
    cmdPreferencesUpdate(args.options);
    return;
  }

  // code-map update
  if ((cmd === 'code-map' || cmd === 'codemap') && sub === 'update') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('code-map update'));
      return;
    }
    cmdCodeMapUpdate(args.options);
    return;
  }

  // migrate
  if (cmd === 'migrate') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('migrate'));
      return;
    }
    cmdMigrate(args.options);
    return;
  }

  // install-hook
  if (cmd === 'install-hook') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('install-hook'));
      return;
    }
    cmdInstallHook(args.options);
    return;
  }

  // uninstall-hook
  if (cmd === 'uninstall-hook') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('uninstall-hook'));
      return;
    }
    cmdUninstallHook(args.options);
    return;
  }

  // index — 搜索索引
  if (cmd === 'index') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('index'));
      return;
    }
    cmdIndex(args.options);
    return;
  }

  // distill — 旧信息蒸馏
  if (cmd === 'distill') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('distill'));
      return;
    }
    cmdDistill(args.options);
    return;
  }

  // import — 历史会话导入
  if (cmd === 'import') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('import'));
      return;
    }
    cmdImport(args.options);
    return;
  }

  // merge — 合并另一个口袋
  if (cmd === 'merge') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('merge'));
      return;
    }
    cmdMerge(args.options, args.positional);
    return;
  }

  // hub — 用户级注册表 + 全局偏好
  if (cmd === 'hub') {
    if (args.options.help || args.options.h) {
      console.log(commandHelp('hub'));
      return;
    }
    cmdHub(args.options, args.positional);
    return;
  }

  const unknown = cmd + (sub ? ' ' + sub : '');
  failJson(args.options, 'Unknown command: ' + unknown);
  console.error(colorize('\n  ❌ Unknown command:', 'red') + ' ' + unknown);
  console.error('     Run "context-pocket-quan help" for available commands.\n');
  process.exit(1);
}

// ============================================================
// 入口
// ============================================================

function runCli() {
  try {
    main();
  } catch (e) {
    // lib 层会抛错（writeAtomic、锁超时、import 缺文件……）。
    // --json 消费方拿到 Node 堆栈就没法解析了，所以这里统一转成一行 JSON。
    const wantsJson = parseArgs(process.argv).options.json;
    if (wantsJson) {
      emitJson({ ok: false, error: e.message }, 1);
    }
    console.error(colorize('\n  ❌ Error:', 'red') + ' ' + (e && e.message ? e.message : String(e)));
    console.error('');
    process.exit(1);
  }
}

module.exports = { parseArgs, runCli };

if (require.main === module) {
  runCli();
}
