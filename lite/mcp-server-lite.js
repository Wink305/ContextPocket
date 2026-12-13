#!/usr/bin/env node
'use strict';

/**
 * ContextPocket Lite — MCP 服务器
 *
 * 11 个工具，与 CLI 的 11 条命令一一对应（context_pocket_<name>）：
 * bootstrap / status / verify / recall / search / why / diff / graph /
 * log_append / log_amend / handoff。
 * stdio 传输层（换行分隔 JSON-RPC）与主包 mcp-server.js 同一套实现。
 *
 * Zero-dependency. Works in Node.js 14+.
 */

const path = require('path');
const { findPocketDir, readConfig, stripPlaceholders, toTId, intOption } = require('./lib/core');
const { parseAll } = require('./lib/parser');
const { verify } = require('./lib/validator');
const { bootstrap } = require('./lib/bootstrap');
const { recall, recallWindow, searchAny, why, diff } = require('./lib/query');
const { appendLogBlock, amendLogBlock, generateHandoff } = require('./lib/writer');
const { deriveLinks, buildContext, formatContextLines, stableGraphView, asOfGraphView, resolveNodeId, neighborView } = require('./lib/links');
const { turnFields, textOption, sectionFields, hasAnySection } = require('./lib/fields');
const { describeWhen } = require('./lib/when');
const { briefRecallLines } = require('./lib/formatter');
const { TOOL_DESCRIPTIONS, SERVER_INSTRUCTIONS, firstUseSteps } = require('./lib/help');

// ============================================================
// 版本
// ============================================================

// lite/package.json 是版本的唯一来源（lib/version.js），CLI 的 --version 读同一处。
const { pkgVersion } = require('./lib/version');
const SERVER_VERSION = pkgVersion().version;

// ============================================================
// 进程内解析复用（3.9 §4.4）
// ============================================================
//
// 只有长驻的 MCP 进程开这个缓存：CLI 一次调用一个进程，开了也永远不命中，
// 还会把"每次都是冷启动"的测试口径搞脏。缓存键是内容哈希 + 解析器版本，
// 每次复用前都重新验证内容身份，所以外部改写同样会被看见。
//
// 它省的是**解析**成本，不是 I/O —— 算内容哈希仍然要读完源文件。
// 只在内存里，进程退出即消失，不写盘。
require('./lib/parser').enableParseCache();

// ============================================================
// MCP stdio transport
// ============================================================
//
// MCP 的 stdio 传输是"换行分隔的 JSON-RPC"：每条消息一行、内部不得有裸换行，
// 行与行之间没有 Content-Length 头（那是 LSP 的 base protocol）。

let pending = '';

process.stdin.setEncoding('utf-8');
process.stdin.on('data', (chunk) => {
  pending += chunk;
  let idx;
  while ((idx = pending.indexOf('\n')) !== -1) {
    const line = pending.slice(0, idx);
    pending = pending.slice(idx + 1);
    handleLine(line);
  }
});

process.stdin.on('end', () => {
  // 处理最后没有换行符的一行
  if (pending.trim()) handleLine(pending);
  pending = '';
});

function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;

  let message;
  try {
    message = JSON.parse(trimmed);
  } catch (e) {
    sendError(null, -32700, 'Parse error: ' + e.message);
    return;
  }

  // JSON-RPC 批量：规范允许数组，逐个处理
  if (Array.isArray(message)) {
    for (const m of message) handleMessage(m);
    return;
  }
  handleMessage(message);
}

function sendMessage(message) {
  // 单行写出：JSON.stringify 不会产出裸换行，天然满足分帧要求
  process.stdout.write(JSON.stringify(message) + '\n');
}

function sendResponse(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendMessage({ jsonrpc: '2.0', id, error: { code, message } });
}

// ============================================================
// 消息处理
// ============================================================

// 从新到老：客户端协商时优先落在它请求的版本上
const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

function handleMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
    sendError((msg && msg.id) || null, -32600, 'Invalid Request: jsonrpc version mismatch');
    return;
  }

  // 通知（无 id）不应有回应
  if (msg.id === undefined || msg.id === null) {
    return;
  }

  switch (msg.method) {
    case 'initialize':
      handleInitialize(msg.id, msg.params || {});
      break;
    case 'ping':
      sendResponse(msg.id, {});
      break;
    case 'tools/list':
      handleToolsList(msg.id);
      break;
    case 'tools/call':
      handleToolsCall(msg.id, msg.params || {});
      break;
    default:
      sendError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

function handleInitialize(id, params) {
  const requested = params.protocolVersion;
  const negotiated = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
    ? requested
    : LATEST_PROTOCOL_VERSION;

  sendResponse(id, {
    protocolVersion: negotiated,
    capabilities: {
      tools: { listChanged: false },
    },
    serverInfo: {
      name: 'context-pocket-xi',
      version: SERVER_VERSION,
    },
    instructions: SERVER_INSTRUCTIONS,
  });
}

// ============================================================
// 工具定义（11 个，与 CLI 的 11 条命令一一对应）
// ============================================================

const TOOLS = [
  // --- Setup ---
  {
    name: 'context_pocket_bootstrap',
    description: TOOL_DESCRIPTIONS.context_pocket_bootstrap,
    inputSchema: {
      type: 'object',
      properties: {
        projectType: {
          type: 'string',
          description: 'Project type: frontend/backend/fullstack/data/mobile (auto-detected if not specified)',
        },
        language: {
          type: 'string',
          enum: ['zh', 'en'],
          description: 'Default language for tags and prompts',
          default: 'zh',
        },
        gitignore: {
          type: 'boolean',
          description: 'true = ignore ContextPocket/ in .gitignore (default); false = commit ContextPocket/ to sync across machines via git',
          default: true,
        },
      },
    },
  },
  // --- Inspection ---
  {
    name: 'context_pocket_status',
    description: TOOL_DESCRIPTIONS.context_pocket_status,
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'context_pocket_verify',
    description: TOOL_DESCRIPTIONS.context_pocket_verify,
    inputSchema: {
      type: 'object',
      properties: {
        quiet: {
          type: 'boolean',
          description: 'Only show errors and warnings',
          default: false,
        },
      },
    },
  },
  {
    name: 'context_pocket_recall',
    description: TOOL_DESCRIPTIONS.context_pocket_recall,
    inputSchema: {
      type: 'object',
      properties: {
        tId: {
          type: 'integer',
          description: 'T-block ID number. Omit it and pass a time window instead to list the turns in that window. Cannot be combined with a window.',
        },
        withContext: {
          type: 'boolean',
          description: 'Append the read-only inbound context derived from log.md, decisions.md and code-map.md (single tId only).',
          default: false,
        },
        rank: {
          type: 'boolean',
          description: 'With withContext: order each inbound bucket by graph relevance (personalized PageRank from this turn) instead of the default type order. Requires withContext. CLI equivalent: --rank.',
          default: false,
        },
        brief: {
          type: 'boolean',
          description: 'Token-lean tier (single tId only): show key facts (User / Action / Decisions / Pitfalls / Conflicts) and fold the remaining sections into a one-line pointer. Omit for the verbatim full turn. The library result is always complete.',
          default: false,
        },
        sinceT: { type: 'integer', description: 'T-id window lower bound (closed)' },
        untilT: { type: 'integer', description: 'T-id window upper bound (closed)' },
        fromDate: { type: 'string', description: 'Date window lower bound, yyyy-mm-dd (closed)' },
        toDate: { type: 'string', description: 'Date window upper bound, yyyy-mm-dd (closed)' },
        limit: { type: 'integer', description: 'Page size for the window listing (0 = all)' },
        offset: { type: 'integer', description: 'Skip the first N turns of the window listing' },
      },
    },
  },
  {
    name: 'context_pocket_search',
    description: TOOL_DESCRIPTIONS.context_pocket_search,
    inputSchema: {
      type: 'object',
      properties: {
        keyword: {
          type: 'string',
          description: 'What to search for. "T7" style queries jump straight to that turn.',
        },
        sinceT: { type: 'integer', description: 'T-id window lower bound (closed)' },
        untilT: { type: 'integer', description: 'T-id window upper bound (closed)' },
        fromDate: { type: 'string', description: 'Date window lower bound, yyyy-mm-dd (closed)' },
        toDate: { type: 'string', description: 'Date window upper bound, yyyy-mm-dd (closed)' },
        limit: { type: 'integer', description: 'Page size (0 = all)' },
        offset: { type: 'integer', description: 'Skip the first N results' },
        expand: {
          type: 'integer',
          description: 'Walk the derived link graph N hops from each hit and append the turns it reaches (1-3; 0 = off). CLI equivalent: --expand',
          default: 0,
        },
        rank: {
          type: 'boolean',
          description: 'With expand: order the graph-linked turns by relevance (personalized PageRank from the hits) instead of hop distance. Requires expand. CLI equivalent: --rank.',
          default: false,
        },
        full: {
          type: 'boolean',
          description: 'Verbose tier: expand the per-hit match-snippet previews. Default false = compact (one line per hit: id / gist / tags / evidence) to save tokens. CLI equivalent: --full',
          default: false,
        },
      },
      required: ['keyword'],
    },
  },
  {
    name: 'context_pocket_why',
    description: TOOL_DESCRIPTIONS.context_pocket_why,
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Full or partial file path to look up',
        },
        limit: {
          type: 'integer',
          description: 'Max hits (default: 10)',
          default: 10,
        },
        expand: {
          type: 'integer',
          description: 'Walk the derived link graph N hops from the direct hits and append the turns it reaches (1-3; 0 = off). CLI equivalent: --expand',
          default: 0,
        },
        rank: {
          type: 'boolean',
          description: 'With expand: order the graph-linked turns by relevance (personalized PageRank from the file hits) instead of hop distance. Requires expand. CLI equivalent: --rank.',
          default: false,
        },
        full: {
          type: 'boolean',
          description: 'Verbose tier: expand the per-hit reference-snippet previews. Default false = compact (evidence badge + gist per hit) to save tokens. CLI equivalent: --full',
          default: false,
        },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'context_pocket_diff',
    description: TOOL_DESCRIPTIONS.context_pocket_diff,
    inputSchema: {
      type: 'object',
      properties: {
        tA: { type: 'integer', description: 'Earlier T-block ID' },
        tB: { type: 'integer', description: 'Later T-block ID' },
      },
      required: ['tA', 'tB'],
    },
  },
  {
    name: 'context_pocket_graph',
    description: TOOL_DESCRIPTIONS.context_pocket_graph,
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['modifies', 'mentions', 'references', 'decided-in', 'supersedes', 'last-changed',
            'tagged', 'opened-in', 'completed-in', 'implements'],
          description: 'Filter to one edge type',
        },
        limit: {
          type: 'integer',
          description: 'Max edges shown (default: 100; 0 = all)',
          default: 100,
        },
        asOf: {
          type: 'integer',
          minimum: 0,
          description: 'Slice the graph to turn T-id (non-negative integer). Same T-id semantics as search --as-of; omit for the full graph.',
        },
        from: {
          type: 'string',
          description: 'Neighbor read: one node id — T12, T12-fix, ADR-7, req:R1, tag:bug, file:path or a bare path. Returns only that node\'s one-hop adjacency (in and out, weak edges included and marked). Combines with type and asOf; omit for the whole graph.',
        },
      },
    },
  },
  // --- Write ---
  {
    name: 'context_pocket_log_append',
    description: TOOL_DESCRIPTIONS.context_pocket_log_append,
    inputSchema: {
      type: 'object',
      properties: {
        gist: {
          type: 'string',
          description: 'One-line summary of this turn (goes in the T-block header)',
        },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Tags for this turn',
        },
        author: { type: 'string', description: 'Who recorded this turn (multi-agent pockets)' },
        user: {
          type: 'string',
          description: 'The user\'s original request, verbatim where possible (### User). Required by verify. '
            + 'If omitted, the turn still appends with a warning; repair with context_pocket_log_amend.',
        },
        action: {
          type: 'string',
          description: 'What actually changed, as "<operation> <repo-relative file path> — <result>"; '
            + 'name every changed file here (### Action). Required by verify. If omitted, the turn still appends '
            + 'with a warning; repair with context_pocket_log_amend. No files field: paths outside Action are weak evidence only.',
        },
        commits: {
          type: 'array',
          items: { type: 'string' },
          description: 'Commit ids',
        },
        decisions: { type: 'string', description: 'Decisions & constraints' },
        pitfalls: { type: 'string', description: 'Pitfalls encountered' },
        preferences: { type: 'string', description: 'Preferences learned' },
        conflicts: { type: 'string', description: 'Conflicts (Lite has no write-time conflict gate — pass them manually)' },
        attachments: { type: 'string', description: 'Attachments' },
        uncertain: { type: 'string', description: 'Open questions' },
        when: {
          type: 'string',
          description: 'When this turn happened: "2026-10-03 09:00 → 11:30", "2026-10-03", a date range, or the user\'s verbatim words (stored as-is). Omit unless the user stated a different time; default is the write clock, never a time inferred from file mtimes.',
        },
        verify: {
          type: 'boolean',
          description: 'Run verify after appending (default true; pass false to skip)',
          default: true,
        },
      },
      required: ['gist'],
    },
  },
  {
    name: 'context_pocket_log_amend',
    description: TOOL_DESCRIPTIONS.context_pocket_log_amend,
    inputSchema: {
      type: 'object',
      properties: {
        tId: { type: 'integer', description: 'T-number of the block to amend (e.g. 7)' },
        author: { type: 'string', description: 'Fill a MISSING ### Author section (never overwrites an author already on that block)' },
        user: { type: 'string', description: "The user's original request for that turn. Fills a missing ### User only; never overwrites an existing request." },
        action: { type: 'string', description: 'What was done in that turn, using "<operation> <repo-relative file path> — <result>". Fills a missing ### Action only; never overwrites an existing Action.' },
        commits: { type: 'string', description: 'Commit hashes from that turn (comma-separated)' },
        decisions: { type: 'string', description: 'Decisions or constraints from that turn' },
        pitfalls: { type: 'string', description: 'Pitfalls from that turn (alias: pitfall)' },
        pitfall: { type: 'string', description: 'Alias of pitfalls' },
        preferences: { type: 'string', description: 'Preferences from that turn' },
        conflicts: { type: 'string', description: 'Conflicts from that turn' },
        uncertain: { type: 'string', description: 'Uncertain items from that turn' },
        attachments: { type: 'string', description: 'Attachment references from that turn' },
        when: { type: 'string', description: 'Time for that turn, same forms as context_pocket_log_append. Added only if the block has no time line; a timestamp recorded at the time is never overwritten.' },
      },
      required: ['tId'],
    },
  },
  {
    name: 'context_pocket_handoff',
    description: TOOL_DESCRIPTIONS.context_pocket_handoff,
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

function handleToolsList(id) {
  sendResponse(id, { tools: TOOLS });
}

// ============================================================
// 工具调用
// ============================================================

function handleToolsCall(id, params) {
  const { name, arguments: args } = params;

  // 隔离开关：统一在工具分发之前拦下，任何工具都拿不到历史内容。
  const isolate = require('./lib/isolate');
  const isoState = isolate.detectIsolation({ cwd: process.cwd() });
  if (isoState.isolated) {
    if (name === 'context_pocket_status') {
      sendResponse(id, {
        content: [{ type: 'text', text: JSON.stringify(isolate.isolatedStatusPayload(isoState)) }],
      });
      return;
    }
    sendResponse(id, {
      content: [{ type: 'text', text: JSON.stringify(isolate.isolatedPayload(isoState, name)) }],
      isError: true,
    });
    return;
  }

  try {
    let result;
    switch (name) {
      case 'context_pocket_bootstrap':
        result = toolBootstrap(args || {});
        break;
      case 'context_pocket_status':
        result = toolStatus();
        break;
      case 'context_pocket_verify':
        result = toolVerify(args || {});
        break;
      case 'context_pocket_recall':
        result = toolRecall(args || {});
        break;
      case 'context_pocket_search':
        result = toolSearch(args || {});
        break;
      case 'context_pocket_why':
        result = toolWhy(args || {});
        break;
      case 'context_pocket_diff':
        result = toolDiff(args || {});
        break;
      case 'context_pocket_graph':
        result = toolGraph(args || {});
        break;
      case 'context_pocket_log_append':
        result = toolLogAppend(args || {});
        break;
      case 'context_pocket_log_amend':
        result = toolLogAmend(args || {});
        break;
      case 'context_pocket_handoff':
        result = toolHandoff();
        break;
      default:
        sendResponse(id, {
          content: [{ type: 'text', text: `Unknown tool: ${name}` }],
          isError: true,
        });
        return;
    }

    sendResponse(id, result);
  } catch (e) {
    sendResponse(id, {
      content: [{ type: 'text', text: `Error: ${e.message}` }],
      isError: true,
    });
  }
}

// ============================================================
// 辅助：获取 pocketDir
// ============================================================

function getPocketDir() {
  const pocketDir = findPocketDir(process.cwd());
  if (!pocketDir) {
    throw new Error('No ContextPocket/ directory found in the current project.\n\nRun context_pocket_bootstrap first to initialize ContextPocket, or check that you\'re in the right project directory.');
  }
  return pocketDir;
}

// ============================================================
// 工具实现
// ============================================================

// --- Setup ---

function toolBootstrap(args) {
  const projectDir = process.cwd();

  // 与 CLI 同规则：已有 ContextPocket/ 是"早就在记了"，不是失败。
  // lib/bootstrap 的拒绝覆盖保护原样保留。
  const fs = require('fs');
  const existingPocket = path.join(projectDir, 'ContextPocket');
  if (fs.existsSync(existingPocket) && fs.statSync(existingPocket).isDirectory()) {
    return {
      content: [{
        type: 'text',
        text: [
          'ℹ️ **ContextPocket/ already exists** — nothing to create, keep recording.',
          '',
          `- **Path:** ${existingPocket}`,
          '- **Next:** read `index.md` + `state.md` to pick up where the last session left off.',
        ].join('\n'),
      }],
    };
  }

  // Lite 永远建 lite 口袋（5 个核心文件，零缓存目录）
  const result = bootstrap(projectDir, {
    projectType: args.projectType,
    mode: 'lite',
    language: args.language,
    gitignore: args.gitignore,
  });

  const lines = [];
  lines.push('✅ **ContextPocket initialized (lite)!**');
  lines.push('');
  lines.push(`- **Path:** ${result.pocketDir}`);
  lines.push(`- **Project type:** ${result.projectType}`);
  lines.push(`- **Language:** ${result.language}`);
  lines.push(`- **Files created:** ${result.filesCopied.length}`);
  for (const f of result.filesCopied) {
    lines.push(`  - ${f}`);
  }
  if (result.gitignore) {
    if (result.gitignore.removed) {
      lines.push(`- **Git:** ContextPocket/ removed from .gitignore (will be committed — sync across machines via git)`);
    } else if (result.gitignore.absent) {
      lines.push(`- **Git:** ContextPocket/ not ignored (will be committed)`);
    } else {
      lines.push(`- **Git:** ContextPocket/ added to .gitignore (project-local)`);
    }
  }
  lines.push('');

  // 初始化里"没做成但不致命"的部分必须交给调用方（agent）
  if (result.warnings && result.warnings.length > 0) {
    lines.push(`⚠ **${result.warnings.length} warning(s) during initialization:**`);
    for (const w of result.warnings) {
      lines.push(`- ${w}`);
    }
    lines.push('');
  }

  lines.push('**Next steps:**');
  lines.push(...firstUseSteps('context-pocket-xi', 'mcp'));
  lines.push('Replace the example values with the real request, change and file path.');
  lines.push('If this client is not running in the project directory, pass its absolute path as `dir` on follow-up calls.');
  lines.push('3. Edit ContextPocket/readme.md with project info');
  lines.push('4. Run context_pocket_verify to check health');

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

// --- Inspection ---

function toolStatus() {
  const pocketDir = getPocketDir();
  const data = parseAll(pocketDir);
  const config = readConfig(pocketDir);

  const lines = [];
  lines.push('**ContextPocket Status (lite)**');
  lines.push('');
  lines.push(`- **Latest:** T${data.log.latestT}`);
  // 归档不会自己发生，所以阈值要在状态里说出口
  const archiveAt = Number(config.archive_at);
  const due = Number.isFinite(archiveAt) && archiveAt > 0 && data.log.lineCount >= archiveAt;
  lines.push(`- **Log:** ${data.log.blocks.length} T-blocks${data.index.hasArchive ? ' (+ archive)' : ''}`
    + (due ? ` — ⚠ ${data.log.lineCount}/${archiveAt} lines past archive_at (archiving lives in the full package)` : ''));
  lines.push(`- **Requirements:** ${data.requirements.openCount} open / ${data.requirements.doneCount} done / ${data.requirements.cancelledCount} cancelled`);
  if (data.requirements.uncertainCount > 0) {
    lines.push(`  - ❓ ${data.requirements.uncertainCount} uncertain`);
  }
  lines.push(`- **Decisions:** ${data.decisions.count} ADRs`);
  lines.push(`- **Mode:** ${config.mode} · language: ${config.language}`);

  // 过滤 state.md 里的模板占位符（bootstrap 预填、尚未填写）
  const nextSteps = stripPlaceholders(data.state.nextSteps);
  if (nextSteps.length > 0) {
    lines.push('');
    lines.push('**Next Steps:**');
    for (const step of nextSteps.slice(0, 5)) {
      lines.push(`- ${step}`);
    }
  } else if (data.log.blocks.length === 0) {
    lines.push('');
    lines.push('**Get started:**');
    lines.push(...firstUseSteps('context-pocket-xi', 'mcp').map((step) => `- ${step}`));
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolVerify(args) {
  const pocketDir = getPocketDir();
  const result = verify(pocketDir);
  const { results, errorCount, warningCount, infoCount } = result;
  const quiet = args.quiet || false;

  const lines = [];
  lines.push('**ContextPocket · Verify (lite)**');
  lines.push('');

  if (errorCount > 0) {
    lines.push(`❌ **${errorCount} error${errorCount > 1 ? 's' : ''} found**`);
  } else if (warningCount > 0) {
    lines.push(`⚠️ **${warningCount} warning${warningCount > 1 ? 's' : ''} found**`);
  } else {
    lines.push('✅ **All checks passed**');
  }
  lines.push(`${infoCount} info items`);
  lines.push('');

  const important = quiet
    ? results.filter(r => r.severity !== 'info')
    : results;

  if (important.length > 0) {
    const byCategory = {};
    for (const r of important) {
      if (!byCategory[r.category]) byCategory[r.category] = [];
      byCategory[r.category].push(r);
    }

    for (const [category, items] of Object.entries(byCategory)) {
      const hasErrors = items.some(i => i.severity === 'error');
      const hasWarnings = items.some(i => i.severity === 'warning');
      const icon = hasErrors ? '❌' : hasWarnings ? '⚠️' : 'ℹ️';

      lines.push(`### ${icon} ${category}`);
      for (const r of items) {
        const prefix = r.severity === 'error' ? '❌' : r.severity === 'warning' ? '⚠️' : 'ℹ️';
        lines.push(`- ${prefix} ${r.message}`);
        if (r.fix) {
          lines.push(`  - *Fix:* ${r.fix}`);
        }
        if (Array.isArray(r.details)) {
          for (const d of r.details) {
            lines.push(`    - ${d}`);
          }
        }
      }
      lines.push('');
    }
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    isError: errorCount > 0,
  };
}

function toolRecall(args) {
  const pocketDir = getPocketDir();
  // 与 CLI 同一份归一：裸 parseInt 会把 "abc" 变成 NaN 再当合法编号传给 recall
  const tId = toTId(args.tId);
  const withContext = args.withContext === true;
  const brief = args.brief === true;

  // 四个窗口参数与 context_pocket_search 同名同义，判据最终都落到 query.filterByTime。
  const sinceT = typeof args.sinceT === 'number' && args.sinceT > 0 ? args.sinceT : null;
  const untilT = typeof args.untilT === 'number' && args.untilT > 0 ? args.untilT : null;
  const fromDate = typeof args.fromDate === 'string' && args.fromDate ? args.fromDate : null;
  const toDate = typeof args.toDate === 'string' && args.toDate ? args.toDate : null;
  const hasWindow = sinceT !== null || untilT !== null || fromDate !== null || toDate !== null;

  if (!Number.isNaN(tId) && hasWindow) {
    return {
      content: [{ type: 'text', text: '❌ Error: tId and a time window cannot be combined. Pass either tId, or sinceT/untilT/fromDate/toDate.' }],
      isError: true,
    };
  }

  if (Number.isNaN(tId) && !hasWindow) {
    return {
      content: [{ type: 'text', text: '❌ Error: tId or a time window is required. Pass tId (positive integer, e.g. 7 or "T7") for one full turn, or sinceT/untilT/fromDate/toDate to list a window.' }],
      isError: true,
    };
  }

  // 与 CLI 同一份互斥：withContext 只对单轮有意义
  if (withContext && Number.isNaN(tId) && hasWindow) {
    return {
      content: [{ type: 'text', text: '❌ Error: withContext applies to a single tId, not to a window listing. Pass tId with withContext, or omit withContext for a window.' }],
      isError: true,
    };
  }

  // brief 同理：它精简的是某一轮的全文，窗口模式没有"全文"可精简
  if (brief && Number.isNaN(tId)) {
    return {
      content: [{ type: 'text', text: '❌ Error: brief applies to a single tId, not to a window listing. Pass tId with brief, or omit brief for a window.' }],
      isError: true,
    };
  }
  if (args.rank === true && !withContext) {
    return {
      content: [{ type: 'text', text: '❌ Error: rank orders withContext output; pass withContext too.' }],
      isError: true,
    };
  }

  // 窗口模式：按坐标浏览时间线（关键词检索是 search 的职责）
  if (Number.isNaN(tId)) {
    const out = recallWindow(pocketDir, {
      sinceT, untilT, fromDate, toDate,
      limit: args.limit,
      offset: args.offset,
    });
    const windowParts = [];
    if (sinceT !== null) windowParts.push(`T >= ${sinceT}`);
    if (untilT !== null) windowParts.push(`T <= ${untilT}`);
    if (fromDate !== null) windowParts.push(`from ${fromDate}`);
    if (toDate !== null) windowParts.push(`to ${toDate}`);
    const lines = [`## Recall: ${out.total} turn${out.total === 1 ? '' : 's'}${windowParts.length ? ' (' + windowParts.join(', ') + ')' : ''}`, ''];
    if (out.turns.length === 0) {
      lines.push('*(no turns in this window)*');
    } else {
      for (const t of out.turns) {
        const tags = t.tags.length > 0 ? ' ' + t.tags.map((x) => `[${x}]`).join('') : '';
        const when = t.when ? describeWhen(t.when) : (t.session || 'no time recorded');
        lines.push(`- **T${t.id}**${tags}: ${t.gist} — *${when}*${t.archived ? ' *(archived)*' : ''}`);
      }
    }
    if (out.hasMore) {
      lines.push('');
      lines.push(`_${out.total - out.offset - out.turns.length} more — next page: {"offset": ${out.offset + out.turns.length}}; all of them: {"limit": 0}_`);
    }
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  const result = recall(pocketDir, tId);
  if (!result) {
    return {
      content: [{ type: 'text', text: `❌ Error: T${tId} not found` }],
      isError: true,
    };
  }

  const context = withContext ? buildContext(pocketDir, tId, { rank: args.rank === true }) : null;

  const lines = [];
  lines.push(`## T${result.id} · ${result.gist}${result.archived ? ' *(archived)*' : ''}`);
  if (result.tags && result.tags.length > 0) {
    lines.push(result.tags.map(t => `[${t}]`).join(' '));
  }
  if (result.session) {
    lines.push(`*Session: ${result.session}*`);
  }
  if (result.when) {
    lines.push(`*When: ${describeWhen(result.when)}*`);
  }
  lines.push('');

  if (brief) {
    // 省 token 分级：关键事实（请求/动作/决策/坑点/冲突）+ 省略指针。
    // 完整原文去掉 brief 即恢复；库层 recall() 始终返回全量 rawText。
    lines.push(...briefRecallLines(result));
  } else if (result.rawText) {
    const rawLines = result.rawText.split('\n');
    for (let i = 1; i < rawLines.length; i++) {
      lines.push(rawLines[i]);
    }
  } else {
    for (const [section, items] of Object.entries(result.sections)) {
      lines.push(`### ${section}`);
      for (const item of items) {
        lines.push(`- ${item}`);
      }
      lines.push('');
    }
  }

  if (context) {
    lines.push('', '### Inbound context (derived, read-only)', ...formatContextLines(context));
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

/**
 * 扫描审计的人读提示（PLAN-3.9 §4.3C）。
 *
 * 只在**扫描**被截断时出现：分页（"N more"）说的是"这一页没给全"，
 * 扫描截断说的是"候选根本没看完"。两者混成一句话，调用方就会把
 * "还有下一页"读成"结果不可信"，或者反过来把真的没扫完当成正常分页。
 *
 * @param {object} read searchAny / why / deriveLinks 填好的读取审计
 * @returns {string|null} 无需提示时返回 null
 */
function readAuditLine(read) {
  if (!read || !read.truncated) return null;
  const ranges = (read.unscanned || [])
    .map((r) => `${r.file} [${r.fromByte}–${r.toByte})`)
    .join(', ');
  return `> ⚠️ scan truncated (${read.scannedBytes}/${read.totalBytes} bytes, ${read.stopReason})` +
    (ranges ? ` — unscanned: ${ranges}` : '');
}

function toolSearch(args) {
  const pocketDir = getPocketDir();
  const keyword = args.keyword;

  if (!keyword) {
    return {
      content: [{ type: 'text', text: '❌ Error: keyword is required' }],
      isError: true,
    };
  }

  // Lite 没有索引：永远现场扫描（noIndex 收下但已无意义，保留参数形状兼容）
  const searchExpand = intOption(args.expand, 0);
  if (args.rank === true && searchExpand === 0) {
    return {
      content: [{ type: 'text', text: '❌ Error: rank orders expand graph context; pass expand too.' }],
      isError: true,
    };
  }
  // 读取审计（3.9 §4.3C）：搜索是全局问题，扫描必须走完；read 如实记下
  // 扫了多少字节、有没有被截断、哪一段没扫。传对象接收，不混进结果契约。
  const searchRead = {};
  const { results, total, hasMore, offset, limit, expansionTruncated } = searchAny(pocketDir, keyword, {
    limit: args.limit,
    offset: args.offset,
    sinceT: typeof args.sinceT === 'number' && args.sinceT > 0 ? args.sinceT : null,
    untilT: typeof args.untilT === 'number' && args.untilT > 0 ? args.untilT : null,
    fromDate: typeof args.fromDate === 'string' && args.fromDate ? args.fromDate : null,
    toDate: typeof args.toDate === 'string' && args.toDate ? args.toDate : null,
    expand: searchExpand,
    rank: args.rank === true,
    read: searchRead,
  });

  // 扩展出来的轮次单独一组：不是关键词命中，是通过图上的关系连过来的
  const direct = results.filter((r) => !r.expanded);
  const linked = results.filter((r) => r.expanded);
  // 输出分级：默认紧凑（一行一命中），full:true 展开命中片段预览
  const full = args.full === true;

  const lines = [];
  const shown = limit !== null && direct.length < total
    ? ` · showing ${offset + 1}–${offset + direct.length}`
    : '';
  lines.push(`## Search: "${keyword}"`);
  lines.push(`${total} match${total !== 1 ? 'es' : ''} found${shown}`);
  lines.push('');

  if (direct.length === 0) {
    lines.push('*(no matches)*');
  } else {
    for (const r of direct) {
      const printHighlights = (r) => {
        // 省 token 分级：默认紧凑（一行一命中）；full:true 才展开片段预览
        if (!full) return;
        if (!r.highlights || r.highlights.length === 0) return;
        for (const h of r.highlights.slice(0, 3)) {
          const snippet = h.text.length > 80 ? h.text.slice(0, 80) + '...' : h.text;
          lines.push(`  - *[${h.field}]* ${snippet}`);
        }
      };

      if (r.type === 'ADR') {
        lines.push(`- **ADR-${r.adrId}**: ${r.title}`);
        printHighlights(r);
      } else if (r.type === 'R') {
        const flag = r.uncertain ? ' ❓' : '';
        lines.push(`- **R${r.rId}** (${r.status})${flag}: ${r.text}`);
        printHighlights(r);
      } else if (r.type === 'pref') {
        lines.push(`- **pref**: ${r.line}`);
        printHighlights(r);
      } else if (r.type === 'FIX') {
        const fixTags = r.tags && r.tags.length > 0
          ? ' ' + r.tags.map(t => `[${t}]`).join('')
          : '';
        lines.push(`- **${r.fixId}**${fixTags}: ${r.gist} → corrects T${r.targetId}${r.archived ? ' *(archived)*' : ''}`);
        printHighlights(r);
      } else {
        const tagsStr = r.tags && r.tags.length > 0
          ? ' ' + r.tags.map(t => `[${t}]`).join('')
          : '';
        lines.push(`- **T${r.id}**${tagsStr}: ${r.gist}${r.archived ? ' *(archived)*' : ''}`);
        printHighlights(r);
      }
    }
  }

  if (linked.length > 0) {
    lines.push('');
    lines.push(`### Related via graph (${linked.length} turn${linked.length === 1 ? '' : 's'})`);
    for (const r of linked) {
      const hops = r.distance + ' hop' + (r.distance === 1 ? '' : 's');
      lines.push(`- **T${r.id}** **[linked]**: ${r.gist} *(via ${r.via}, ${hops})*`);
    }
  }
  // 截断提示独立于 linked 块：扩展轮次全被截掉时更要说明"还有更多"
  if (expansionTruncated) {
    lines.push('- *(additional graph context omitted at the 100-node safety limit)*');
  }

  // 截断必须可见：否则调用方以为"就这些"，而真实总数在 total 里
  if (hasMore) {
    lines.push('');
    lines.push(`_${total - offset - direct.length} more — next page: {"offset": ${offset + direct.length}}; all of them: {"limit": 0}_`);
  }
  // 扫描截断与分页是两件事：分页只说"这一页没给全"，扫描截断说"候选没看完"
  const searchScanLine = readAuditLine(searchRead);
  if (searchScanLine) {
    lines.push('');
    lines.push(searchScanLine);
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

function toolWhy(args) {
  const pocketDir = getPocketDir();
  const filePath = args.filePath;

  if (!filePath) {
    return {
      content: [{ type: 'text', text: '❌ Error: filePath is required' }],
      isError: true,
    };
  }

  // 与 CLI 的 why 同一条归一：limit=0 不该被当成"没给"而变回默认值
  const limit = Math.max(1, intOption(args.limit, 10));
  const whyExpand = intOption(args.expand, 0);
  if (args.rank === true && whyExpand === 0) {
    return {
      content: [{ type: 'text', text: '❌ Error: rank orders expand graph context; pass expand too.' }],
      isError: true,
    };
  }
  // 读取审计（3.9 §4.3C）：反向检索也是全局问题，扫描走完，read 如实记下范围
  const whyRead = {};
  const results = why(pocketDir, filePath, { limit, expand: whyExpand, rank: args.rank === true, read: whyRead });
  // 输出分级：默认紧凑（证据徽章 + gist），full:true 展开引用片段
  const full = args.full === true;

  // linked = 通过图上的关系连过来的轮次（它没碰过这个文件）
  const direct = results.filter(r => r.evidence !== 'linked');
  const linked = results.filter(r => r.evidence === 'linked');

  const lines = [];
  const changedN = direct.filter(r => r.evidence === 'changed').length;
  lines.push(`## Why: "${filePath}"`);
  lines.push(`${direct.length} T-block${direct.length !== 1 ? 's' : ''} referenced this file (${changedN} changed it, ${direct.length - changedN} only mentioned it)`);
  lines.push('');

  if (direct.length === 0) {
    lines.push('*(no references found)*');
  } else {
    for (const r of direct) {
      const tagsStr = r.tags.length > 0
        ? ' ' + r.tags.map(t => `[${t}]`).join('')
        : '';
      const badge = r.evidence === 'changed' ? '**[changed]**' : '**[mentioned only]**';
      lines.push(`- **T${r.id}** ${badge}${tagsStr}: ${r.gist}${r.archived ? ' *(archived)*' : ''}`);
      // 省 token 分级：默认只给证据徽章 + gist；full:true 才展开引用片段
      if (full) {
        for (const ref of r.references.slice(0, 3)) {
          const snippet = ref.text.length > 80 ? ref.text.slice(0, 80) + '...' : ref.text;
          lines.push(`  - *[${ref.section}]* ${snippet}`);
        }
      }
    }
    if (changedN === 0) {
      lines.push('');
      lines.push('> ⚠️ No T-block records *changing* this file — every hit above only mentions it (Attachments / Uncertain / Conflicts / Pitfalls …). Treat the "why" as unresolved.');
    }
  }

  if (linked.length > 0) {
    lines.push('');
    lines.push(`### Related via graph (${linked.length} turn${linked.length === 1 ? '' : 's'})`);
    for (const r of linked) {
      const hops = r.distance + ' hop' + (r.distance === 1 ? '' : 's');
      lines.push(`- **T${r.id}** **[linked]**: ${r.gist} *(via ${r.via}, ${hops})*`);
    }
  }
  if (results.expansionTruncated) {
    lines.push('- *(additional graph context omitted at the 100-node safety limit)*');
  }
  const whyScanLine = readAuditLine(whyRead);
  if (whyScanLine) {
    lines.push('');
    lines.push(whyScanLine);
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}

// --- Derived link graph（运行时派生，Lite 无缓存）---

function toolGraph(args) {
  const pocketDir = getPocketDir();
  const typeFilter = args.type === undefined || args.type === null || String(args.type).trim() === ''
    ? null
    : String(args.type).trim();

  const KNOWN_TYPES = ['modifies', 'mentions', 'references', 'decided-in', 'supersedes', 'last-changed',
    'tagged', 'opened-in', 'completed-in', 'implements'];
  if (typeFilter && !KNOWN_TYPES.includes(typeFilter)) {
    return {
      content: [{ type: 'text', text: `❌ Error: unknown edge type "${typeFilter}". Known types: ${KNOWN_TYPES.join(', ')}.` }],
      isError: true,
    };
  }

  const limit = intOption(args.limit, 100);
  // asOf：轮次时间切片（3.8）。与 CLI 的 --as-of 同一口径 —— 非负整数 T-id。
  let asOf = null;
  if (args.asOf !== undefined && args.asOf !== null && String(args.asOf).trim() !== '') {
    asOf = Number(args.asOf);
    if (!Number.isInteger(asOf) || asOf < 0) {
      return {
        content: [{ type: 'text', text: '❌ Error: asOf must be a non-negative integer T-id.' }],
        isError: true,
      };
    }
  }
  // Lite：每次调用都现场派生，零写盘 —— 没有 rebuild / verify action
  // （那些管理的是 full 包的 assets/graph.jsonl 缓存）。
  const graphRead = {};
  const graph = deriveLinks(pocketDir, { read: graphRead });
  // 与 CLI 共用 xi-graph/v2 的稳定顺序：节点按 id、边按 (from, to, type) 升序。
  // 两个入口的 limit 截断必须落在同一批边上，否则命令面与工具面会各说一套。
  const stable = stableGraphView(graph);
  const sliced = asOfGraphView(stable, asOf);

  // §4.3E Neighbor Read：from 只回答一个节点的一跳邻接。复用 graph 工具本身
  // （工具总数不变），派生与排序与 CLI 的 `graph --from` 同一份实现。
  const fromRaw = args.from === undefined || args.from === null || String(args.from).trim() === ''
    ? null
    : String(args.from).trim();
  if (fromRaw !== null) {
    const nodeId = resolveNodeId(sliced, fromRaw);
    if (!nodeId) {
      // 与 CLI 同一套措辞：节点存在但不在 asOf 切片里，和"根本没这个节点"要分开说
      const outsideSlice = asOf === null ? null : resolveNodeId(stable, fromRaw);
      if (outsideSlice) {
        return {
          content: [{ type: 'text', text: `❌ Error: "${fromRaw}" exists but is not present at T${asOf} — the asOf slice excludes it.` }],
          isError: true,
        };
      }
      return {
        content: [{ type: 'text', text: `❌ Error: no node matches "${fromRaw}" in this pocket. Try a T-id (T12), an ADR (ADR-7), a requirement (req:R1), a tag (tag:bug) or a file path.` }],
        isError: true,
      };
    }
    const view = neighborView(sliced, nodeId, { type: typeFilter });
    const shownEdges = limit === 0 ? view.edges : view.edges.slice(0, limit);
    const edgeTruncated = limit === 0 ? false : view.edges.length > shownEdges.length;
    const outEdges = shownEdges.filter((e) => e.from === nodeId);
    const inEdges = shownEdges.filter((e) => e.from !== nodeId);

    const lines = [];
    lines.push('## ContextPocket Lite · Neighbor read');
    lines.push(`- **${view.node.id}** · ${view.node.type}${view.node.label ? ' · ' + view.node.label : ''}`);
    lines.push(`- Neighbors: ${view.stats.neighbors} · Edges: ${view.stats.edges} (out ${view.stats.outbound} · in ${view.stats.inbound} · weak ${view.stats.weak})`);
    const typeParts = Object.keys(view.stats.byType).sort().map((t) => `${t} ${view.stats.byType[t]}`);
    if (typeParts.length) lines.push(`- By type: ${typeParts.join(' · ')}`);
    lines.push('- Derived: runtime, one hop only — no cache file, nothing is written');
    if (asOf !== null) lines.push(`- As of T${asOf}: ${view.stats.neighbors} neighbors in scope`);
    lines.push('');

    if (edgeTruncated) {
      lines.push(`*${view.edges.length} edges, showing first ${shownEdges.length} — pass limit=0 for all.*`);
      lines.push('');
    }
    if (shownEdges.length === 0) {
      lines.push(`*(no edges touch this node${typeFilter ? ` of type "${typeFilter}"` : ''})*`);
    }
    const edgeLine = (e) => {
      const weak = e.evidence === 'weak' ? ' · **weak**' : '';
      const via = e.via ? ` · via ${e.via}` : '';
      const src = `source ${e.source}${e.tId !== null && e.tId !== undefined ? ' · T' + e.tId : ''}`;
      return `- \`${e.from}\` —${e.type}→ \`${e.to}\`${weak}${via} (${src})`;
    };
    if (outEdges.length) {
      lines.push(`### Out (${outEdges.length})`);
      outEdges.forEach((e) => lines.push(edgeLine(e)));
    }
    if (inEdges.length) {
      if (outEdges.length) lines.push('');
      lines.push(`### In (${inEdges.length})`);
      inEdges.forEach((e) => lines.push(edgeLine(e)));
    }
    lines.push('');
    lines.push('One hop only — pass expand (1-3) on search / why to walk further, or omit from for the whole graph.');
    const neighborScanLine = readAuditLine(graphRead);
    if (neighborScanLine) lines.push(neighborScanLine);

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  }

  let edges = sliced.edges;
  if (typeFilter) edges = edges.filter((e) => e.type === typeFilter);
  const total = edges.length;
  const shown = limit === 0 ? edges : edges.slice(0, limit);

  const nodesByType = {};
  for (const n of sliced.nodes) nodesByType[n.type] = (nodesByType[n.type] || 0) + 1;
  // 与 CLI 同口径：不切片时沿用 deriveLinks 的 stats，切片时两个数字必须自洽。
  const statsNodes = asOf === null ? graph.stats.nodes : sliced.nodes.length;
  const statsEdges = asOf === null ? graph.stats.edges : sliced.edges.length;
  const statsByType = asOf === null
    ? graph.stats.byType
    : sliced.edges.reduce((acc, e) => { acc[e.type] = (acc[e.type] || 0) + 1; return acc; }, {});

  const lines = [];
  lines.push('## ContextPocket Lite · Derived link graph');
  lines.push(`- Nodes: ${statsNodes} (${Object.keys(nodesByType).sort().map((t) => `${nodesByType[t]} ${t}`).join(', ')})`);
  const parts = Object.keys(statsByType).sort().map((t) => `${t} ${statsByType[t]}`);
  lines.push(`- Edges: ${statsEdges}${parts.length ? ' — ' + parts.join(' · ') : ''}`);
  lines.push('- Derived: runtime, on every call — no cache file, nothing is written');
  if (asOf !== null) {
    lines.push(`- As of T${asOf}: ${sliced.nodes.length} nodes · ${sliced.edges.length} edges in scope`);
  }
  lines.push('');

  const title = typeFilter
    ? `### ${typeFilter} edges (${total})`
    : `### Edges (${total}${limit !== 0 && total > shown.length ? `, showing first ${shown.length} — pass limit=0 for all, type to filter` : ''})`;
  lines.push(title);
  if (shown.length === 0) {
    lines.push(`*(no edges${typeFilter ? ` of type "${typeFilter}"` : ''} derived from this pocket)*`);
  }
  for (const e of shown) {
    const weak = e.evidence === 'weak' ? ' · **weak**' : '';
    const via = e.via ? ` · via ${e.via}` : '';
    const src = `source ${e.source}${e.tId !== null && e.tId !== undefined ? ' · T' + e.tId : ''}`;
    lines.push(`- \`${e.from}\` —${e.type}→ \`${e.to}\`${weak}${via} (${src})`);
  }
  lines.push('');
  lines.push('Derived from log.md / log-archive.md / decisions.md / code-map.md / requirements.md — every edge cites its source; weak evidence is marked.');
  const graphScanLine = readAuditLine(graphRead);
  if (graphScanLine) lines.push(graphScanLine);

  return { content: [{ type: 'text', text: lines.join('\n') }] };
}

// --- Write ---

function toolLogAppend(args) {
  const pocketDir = getPocketDir();

  // gist 会落在块头 `## T7 · <gist> · [标签]` 上：只收文本，`{ gist: true }` 与没传同罪
  const gist = textOption(args, 'gist');
  if (!gist) {
    return {
      content: [{ type: 'text', text: '❌ Error: gist is required' }],
      isError: true,
    };
  }

  // 字段形状与 CLI 入口共用一份定义（lib/fields.js）
  const fields = turnFields(args);
  const result = appendLogBlock(pocketDir, fields);

  let output = `✅ **T${result.tId} added:** ${gist}`;
  const { describeWhenLine } = require('./lib/when');
  const whenLine = describeWhenLine(result.when);
  if (whenLine) {
    // 把这一轮真正记下的时间回给 Agent：它下一步就该确认这个时间对不对。
    output += `\n⏱ ${whenLine}`;
  }
  if (result.whenSkipped) {
    // Agent 给了 when，却因为 pocket 停在 v1 没落盘；不说就等于把话吞了
    output += `\n⚠️ ${result.whenSkipped}`;
  }
  // 本轮新建的块缺了 verify 会判 ERROR 的小节：当场给修法
  if (result.missingSections && result.missingSections.length > 0) {
    output += `\n🧾 T${result.tId} is missing ${result.missingSections.join(' / ')} — verify counts that as an ERROR. Fill it now: context_pocket_log_amend { tId: ${result.tId}, ${result.missingSections.map((s) => (s === 'User' ? 'user: "…"' : 'action: "…"')).join(', ')} }`;
  }

  if (args.verify !== false) {
    const verifyResult = verify(pocketDir);
    if (verifyResult.errorCount > 0) {
      output += `\n\n⚠️ **Verification found ${verifyResult.errorCount} error(s).** Run context_pocket_verify for details.`;
    }
  }

  return {
    content: [{ type: 'text', text: output }],
  };
}

function toolLogAmend(args) {
  const pocketDir = getPocketDir();

  const tId = toTId(args.tId);
  if (Number.isNaN(tId)) {
    return {
      content: [{ type: 'text', text: '❌ Error: tId (integer) is required' }],
      isError: true,
    };
  }

  const payload = sectionFields(args);
  if (!hasAnySection(payload)) {
    return {
      content: [{ type: 'text', text: '❌ Error: pass at least one section to fill' }],
      isError: true,
    };
  }

  const result = amendLogBlock(pocketDir, tId, payload);
  if (!result.success) {
    return {
      content: [{ type: 'text', text: `❌ Error: ${result.error}` }],
      isError: true,
    };
  }

  let output;
  if (result.unchanged && result.filled.length === 0) {
    output = `ℹ️ **T${tId} unchanged** — those sections already exist and are never overwritten.`;
  } else {
    output = `✅ **T${tId} amended** — filled: ${result.filled.join(', ')}`;
  }
  if (result.when) {
    output += `\n⏱ ${result.when}`;
  }
  if (result.skipped.length > 0) {
    output += `\n\nAlready present, left untouched: ${result.skipped.join(', ')}`;
  }

  return { content: [{ type: 'text', text: output }] };
}

function toolHandoff() {
  const pocketDir = getPocketDir();
  const result = generateHandoff(pocketDir);

  return {
    content: [
      {
        type: 'text',
        text: `✅ **Handoff generated:** T${result.tId} · ${result.date}\n\nFile: ContextPocket/handoff.md`,
      },
    ],
  };
}

function toolDiff(args) {
  const pocketDir = getPocketDir();
  const tA = toTId(args.tA);
  const tB = toTId(args.tB);

  if (Number.isNaN(tA) || Number.isNaN(tB)) {
    return {
      content: [{ type: 'text', text: '❌ Error: both tA and tB are required (positive integers)' }],
      isError: true,
    };
  }

  const result = diff(pocketDir, tA, tB);

  const lines = [];
  lines.push(`## Diff: T${result.tA} → T${result.tB}`);
  lines.push(`*${result.gistA} → ${result.gistB}*`);
  lines.push('');

  lines.push('### Requirements');
  if (result.requirements.added.length === 0 &&
      result.requirements.completed.length === 0 &&
      result.requirements.cancelled.length === 0) {
    lines.push('*(no changes)*');
  } else {
    for (const r of result.requirements.added) {
      lines.push(`- ➕ R${r.id}: ${r.text} (opened T${r.openedAt})`);
    }
    for (const r of result.requirements.completed) {
      lines.push(`- ✅ R${r.id}: ${r.text} (completed T${r.completedAt})`);
    }
    for (const r of result.requirements.cancelled) {
      lines.push(`- ❌ R${r.id}: ${r.text} (cancelled T${r.cancelledAt})`);
    }
  }
  lines.push('');

  lines.push('### Decisions');
  if (result.decisions.added.length === 0) {
    lines.push('*(no new ADRs)*');
  } else {
    for (const adr of result.decisions.added) {
      lines.push(`- ➕ ADR-${adr.id}: ${adr.title} (T${adr.createdAt})`);
    }
  }
  lines.push('');

  lines.push('### Files');
  if (result.files.added.length === 0 &&
      result.files.removed.length === 0 &&
      result.files.modified.length === 0) {
    lines.push('*(no file changes detected)*');
  } else {
    for (const f of result.files.added) lines.push(`- ➕ ${f}`);
    for (const f of result.files.removed) lines.push(`- ➖ ${f}`);
    for (const f of result.files.modified) lines.push(`- 🔄 ${f}`);
  }

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
  };
}
