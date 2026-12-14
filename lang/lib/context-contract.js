'use strict';

/**
 * ContextPocket — Context Contract（3.6）
 *
 * 3.5 解决"找得到记忆"。这一层解决"敢不敢照这份记忆动手"：
 *
 *   硬约束（红线 / 否决 / 未解决失败 / 阻塞冲突）优先占预算，不可静默省略；
 *   待确认项（缺失证据 / 过期结论 / 需要人决定）触发 ASK；
 *   背景上下文用剩余预算，可以压缩或省略；
 *   判定只有三个：GO / ASK / STOP，且必须带稳定的原因码。
 *
 * 这不是提示词技巧，而是编译期不变量：
 * **产物中的硬约束集合必须完整覆盖快照中的硬约束集合。**
 * 放不下就只能 STOP，并把省略项完整列出来 —— 不允许截断后假装完整。
 *
 * 边界：
 *   - 只读：不刷新搜索索引、不写图缓存、不改任何 Markdown；
 *   - 回执只证明完整性与漂移，不证明内容客观为真，也不做签名或身份系统；
 *   - 不自动执行 Markdown 里提到的任何命令。
 */

const fs = require('fs');
const path = require('path');

const { parseAbsolute } = require('./parser');
const { getProjectRoot } = require('./core');
const { reviewMemory } = require('./memory-ir');
const { checkMemoryQuality } = require('./memory-quality');
const {
  createSnapshot,
  snapshotIdentity,
  canonicalJson,
  sha256,
  normalizeText,
} = require('./memory-snapshot');
const { buildNodeGraph, claimStatus } = require('./node-graph');
const { upgradeReceipt } = require('./graph-receipt');

const CONTRACT_SCHEMA = 'context-contract/v1';
const RECEIPT_SCHEMA = 'contextpocket-receipt/v1';

const DEFAULT_MAX_CHARS = 6000;
const DEFAULT_HARD_RATIO = 0.4;
const DEFAULT_ASK_RATIO = 0.2;
const MAX_FILE_HASH_BYTES = 2 * 1024 * 1024;

/** 稳定原因码。文案可以变，机器契约不能含糊。 */
const REASON = {
  STALE_SNAPSHOT: 'STALE_SNAPSHOT',
  INVALID_RECEIPT: 'INVALID_RECEIPT',
  HARD_CONSTRAINT_OVER_BUDGET: 'HARD_CONSTRAINT_OVER_BUDGET',
  HARD_CONSTRAINT_OMITTED: 'HARD_CONSTRAINT_OMITTED',
  UNRESOLVED_CONFLICT: 'UNRESOLVED_CONFLICT',
  MISSING_EVIDENCE: 'MISSING_EVIDENCE',
  STALE_EVIDENCE: 'STALE_EVIDENCE',
  QUALITY_BLOCKER: 'QUALITY_BLOCKER',
};

/** 失败/否决/未决的标签别名。只认显式标记，绝不从正文措辞里猜。 */
const TAG_ALIASES = {
  failure: 'failure',
  '失败': 'failure',
  veto: 'veto',
  '否决': 'veto',
  'open-question': 'open-question',
  'open_question': 'open-question',
  'openquestion': 'open-question',
  '未决': 'open-question',
  '未决问题': 'open-question',
};

function charLength(value) {
  return Array.from(String(value)).length;
}

/**
 * 字节序比较：回执要字节稳定，就不能依赖 localeCompare（结果随 ICU 版本漂）。
 */
function compareStrings(a, b) {
  if (a === b) return 0;
  return String(a) < String(b) ? -1 : 1;
}

function normalizeTag(tag) {
  return String(tag || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
}

/** 一个 T-block 是否带某类显式标记。 */
function hasTag(eventTags, eventId, wanted) {
  const tags = (eventTags && eventTags[eventId]) || [];
  return tags.some((tag) => TAG_ALIASES[normalizeTag(tag)] === wanted);
}

/** 只把真正的"关闭"算关闭：被更正、被替代、已结束。 */
function isClosed(assertion) {
  const status = claimStatus(assertion);
  return status === 'corrected' || status === 'superseded' || status === 'ended';
}

function boundedInt(value, fallback, min, max, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return parsed;
}

function boundedRatio(value, fallback, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1) {
    throw new Error(`${name} must be a number greater than 0 and at most 1`);
  }
  return parsed;
}

/** 仓库相对路径的当前哈希；读不到（被删/太大）返回 null。 */
function hashRepoFile(projectDir, relPath) {
  try {
    const full = path.join(projectDir, relPath);
    const stat = fs.statSync(full);
    if (!stat.isFile() || stat.size > MAX_FILE_HASH_BYTES) return null;
    return sha256(normalizeText(fs.readFileSync(full, 'utf-8')));
  } catch (e) {
    return null;
  }
}

/**
 * 收集硬约束与待确认项。
 *
 * 只认三类显式证据：
 *   1. absolute.md 的 🔒 条目（用户亲手写的红线）；
 *   2. T-block 上的 [veto] / [failure] / [open-question] 标记；
 *   3. review 的显式发现（阻塞质量项、未决冲突、缺失来源）。
 * 任何"从措辞里推断禁止"的做法都不在这里 —— 猜出来的红线比没有红线更危险。
 */
function collectFindings(pocketDir, snapshot, review, options) {
  const hard = [];
  const open = [];
  const closed = [];
  const ir = snapshot.ir;

  // 1) absolute.md 红线
  const absolute = parseAbsolute(pocketDir);
  for (const entry of absolute.entries) {
    const text = (entry.content || entry.gist || '').trim();
    if (!text) continue;
    hard.push({
      claimId: `absolute:T${entry.tId}`,
      kind: 'red-line',
      text,
      source: `absolute.md#T${entry.tId}`,
      state: 'active',
      evidenceStrength: 'strong',
      eventId: null,
    });
  }

  // 2) 显式标记的 T-block
  const claimsByEvent = new Map();
  for (const assertion of ir.assertions) {
    if (!claimsByEvent.has(assertion.node)) claimsByEvent.set(assertion.node, []);
    claimsByEvent.get(assertion.node).push(assertion);
  }

  // 事件级关闭判定：一个块可能一条 claim 都没有（只写了 User/Action），
  // 但 `Corrects T<n>` / `Supersedes` 仍然必须能把旧失败关掉。
  // 这里直接读既有派生图的边 —— 关闭是显式关系，不是文本推断。
  const closedEvents = new Set();
  const eventLabels = new Map();
  for (const node of (snapshot.legacyGraph && snapshot.legacyGraph.nodes) || []) {
    if (node.label) eventLabels.set(node.id, node.label);
  }
  for (const edge of (snapshot.legacyGraph && snapshot.legacyGraph.edges) || []) {
    if (edge.type === 'supersedes') closedEvents.add(edge.to);
    if (edge.type === 'references' && (edge.via === 'corrects' || edge.via === 'fix')) {
      closedEvents.add(edge.to);
    }
  }

  const eventIds = Object.keys(snapshot.eventTags || {}).sort();
  for (const eventId of eventIds) {
    const claims = claimsByEvent.get(eventId) || [];
    const tagged = {
      failure: hasTag(snapshot.eventTags, eventId, 'failure'),
      veto: hasTag(snapshot.eventTags, eventId, 'veto'),
      'open-question': hasTag(snapshot.eventTags, eventId, 'open-question'),
    };
    if (!tagged.failure && !tagged.veto && !tagged['open-question']) continue;

    // 一个块可能没有可用的 claim（例如只有 User/Action）——用块摘要兜底，
    // 否则"我明明写了 [veto] 却没进契约"这种沉默失效最难排查。
    const rows = claims.length > 0 ? claims : [{
      id: null,
      text: eventLabels.get(eventId) || eventId,
      source: `log.md#${eventId}`,
      node: eventId,
      kind: 'event',
      status: 'undeclared',
      temporalState: closedEvents.has(eventId) ? 'corrected' : 'unspecified',
    }];

    for (const claim of rows) {
      const entry = {
        claimId: claim.id || `${eventId}:${tagged.failure ? 'failure' : tagged.veto ? 'veto' : 'open-question'}`,
        kind: tagged.veto ? 'veto' : tagged.failure ? 'failure' : 'open-question',
        text: String(claim.text || '').trim(),
        source: claim.source || `log.md#${eventId}`,
        state: (isClosed(claim) || closedEvents.has(eventId)) ? 'closed' : 'active',
        evidenceStrength: tagged.veto ? 'strong' : 'strong',
        eventId,
      };
      if (entry.state === 'closed') {
        closed.push(entry);
        continue;
      }
      if (entry.kind === 'open-question') {
        open.push({
          claimId: entry.claimId,
          kind: 'open-question',
          text: entry.text,
          source: entry.source,
          reasonCode: REASON.MISSING_EVIDENCE,
          eventId,
        });
      } else {
        hard.push(entry);
      }
    }
  }

  // 3) review 发现：阻塞项、未决冲突、缺失来源、过期结论
  const findings = (review && review.findings) || [];
  for (const finding of findings) {
    if (finding.type === 'possible_conflict') {
      hard.push({
        claimId: `conflict:${finding.id}`,
        kind: 'conflict',
        text: finding.message,
        source: finding.source || 'ContextPocket/conflicts',
        state: 'active',
        evidenceStrength: 'weak',
        eventId: null,
        reasonCode: REASON.UNRESOLVED_CONFLICT,
      });
    } else if (finding.type === 'missing_evidence_source') {
      open.push({
        claimId: `missing:${finding.id}`,
        kind: 'missing-evidence',
        text: finding.message,
        source: finding.source,
        reasonCode: REASON.MISSING_EVIDENCE,
        eventId: null,
      });
    } else if (finding.type === 'declared_stale') {
      open.push({
        claimId: `stale:${finding.id}`,
        kind: 'stale-evidence',
        text: finding.message,
        source: finding.source,
        reasonCode: REASON.STALE_EVIDENCE,
        eventId: null,
      });
    } else if (finding.type === 'declared_uncertainty') {
      open.push({
        claimId: `uncertain:${finding.id}`,
        kind: 'uncertain',
        text: finding.message,
        source: finding.source,
        reasonCode: REASON.MISSING_EVIDENCE,
        eventId: null,
      });
    }
  }

  // 4) 阻塞质量项：不是"文本约束"，而是"结构坏了，先修再谈契约"
  const quality = options.quality;
  if (quality && quality.blockers) {
    for (const blocker of quality.blockers) {
      hard.push({
        claimId: `quality:${blocker.category}:${blocker.file || ''}:${blocker.message || ''}`,
        kind: 'quality-blocker',
        text: blocker.message,
        source: blocker.file ? `${blocker.file}${blocker.line ? '#L' + blocker.line : ''}` : 'ContextPocket/',
        state: 'active',
        evidenceStrength: 'strong',
        eventId: null,
        reasonCode: REASON.QUALITY_BLOCKER,
      });
    }
  }

  const dedupe = (list) => {
    const seen = new Set();
    const out = [];
    for (const item of list) {
      const key = item.claimId + '\u0000' + item.text;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out.sort((a, b) => compareStrings(a.claimId, b.claimId) || compareStrings(a.text, b.text));
  };

  return {
    hardConstraints: dedupe(hard),
    openQuestions: dedupe(open),
    closedConstraints: dedupe(closed),
  };
}

function renderConstraint(item) {
  const strength = item.evidenceStrength === 'strong' ? 'strong' : item.evidenceStrength;
  return `- [${item.kind}] ${item.text} (${item.source}) · state: ${item.state} · evidence: ${strength}`;
}

function renderOpen(item) {
  return `- [${item.kind}] ${item.text} (${item.source}) · ${item.reasonCode}`;
}

function renderBackground(item) {
  const first = (item.excerpts || [])[0];
  const excerpt = first ? ` — ${first.text}` : '';
  return `- [${item.ref}] ${item.title} (${item.source})${excerpt}`;
}

/**
 * 编译一份工作契约。
 *
 * @param {string} pocketDir
 * @param {string} task
 * @param {object} [options]
 * @param {object} [options.snapshot] 复用调用方已建好的快照
 * @param {number} [options.maxChars] 总预算（Unicode code points）
 * @param {number} [options.hardBudgetRatio] 硬约束车道占比（默认 0.4）
 * @param {function} [options.backgroundProvider] 背景上下文提供者（CLI/MCP 传入 buildContextPack）
 * @param {boolean} [options.quality] 是否跑质量门禁（默认 true）
 * @param {string} [options.expectedSnapshotId] 期望的快照；不一致即 STOP
 */
/**
 * 回执 v2 的证明节点：取硬约束的事件 id，映射成**图里的节点 id**，去重、
 * 按码点序、截断到 8 条。
 *
 * 为什么要映射：`item.eventId` 是 legacy 的 `T4`，图里的节点 id 是 `event:T4`。
 * 直接拿 `T4` 去建证明会得到一条 **exclusion**（证明「T4 不在图里」）—— 技术上
 * 验得过，但语义上是假的：我们想证明的是那个事件节点在不在，而不是一个不存在的
 * id 不在。所以先按 `id` 或 `legacyId` 解析，解析不到就**不建证明**，不拿排除
 * 证明充数。
 *
 * 为什么要有上限：证明每条都带兄弟哈希与节点 id，`proofs` 会随硬约束数量线性
 * 膨胀，而 `.ctxpack.md` 是给人看、也可能进版本库的文件。
 * 为什么必须排序再截断：输入顺序来自解析顺序，同一份记忆换个顺序就该得到同一份
 * 回执字节 —— 否则「同一快照同一策略字节稳定」这条不变量当场破掉。
 */
const MAX_RECEIPT_PROOFS = 8;

function receiptProofNodeIds(items, graph) {
  const known = new Set();
  const byLegacyId = new Map();
  for (const node of (graph && graph.nodes) || []) {
    if (!node || !node.id) continue;
    known.add(node.id);
    if (node.legacyId) byLegacyId.set(String(node.legacyId), node.id);
  }
  const ids = [];
  for (const item of items || []) {
    if (!item || !item.eventId) continue;
    const raw = String(item.eventId);
    const id = known.has(raw) ? raw : byLegacyId.get(raw);
    if (!id) continue;
    if (ids.indexOf(id) === -1) ids.push(id);
  }
  return ids.sort().slice(0, MAX_RECEIPT_PROOFS);
}

function compileContract(pocketDir, task, options = {}) {
  const query = typeof task === 'string' ? task.trim() : '';
  if (!query) throw new Error('task is required');

  const maxChars = boundedInt(options.maxChars, DEFAULT_MAX_CHARS, 256, 100000, 'maxChars');
  const hardRatio = boundedRatio(options.hardBudgetRatio, DEFAULT_HARD_RATIO, 'hardBudgetRatio');
  const askRatio = boundedRatio(options.askRatio, DEFAULT_ASK_RATIO, 'askRatio');
  const projectDir = options.projectDir || getProjectRoot(pocketDir);

  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir });
  const graph = options.graph || snapshot.nodeGraph || buildNodeGraph(pocketDir, { snapshot });

  const quality = options.quality === false
    ? null
    : (options.qualityReport || checkMemoryQuality(pocketDir, { snapshot }));
  const review = options.reviewReport || reviewMemory(pocketDir, { snapshot });

  const found = collectFindings(pocketDir, snapshot, review, { quality });

  // ---- 双车道预算 ----
  const hardCap = Math.max(1, Math.floor(maxChars * hardRatio));
  const askCap = Math.max(0, Math.floor(maxChars * askRatio));
  const headerReserve = Math.min(400, Math.floor(maxChars * 0.15));
  const bgCap = Math.max(0, maxChars - hardCap - askCap - headerReserve);

  const hardIncluded = [];
  const omittedConstraintIds = [];
  let hardUsed = 0;
  for (const item of found.hardConstraints) {
    const cost = charLength(renderConstraint(item)) + 1;
    // 硬约束永不因"背景更划算"被挤出：这里只跟硬车道自己的上限比较。
    if (hardUsed + cost > hardCap) {
      omittedConstraintIds.push(item.claimId);
      continue;
    }
    hardUsed += cost;
    hardIncluded.push(item);
  }

  const openIncluded = [];
  const omittedOpenIds = [];
  let askUsed = 0;
  for (const item of found.openQuestions) {
    const cost = charLength(renderOpen(item)) + 1;
    if (askUsed + cost > askCap) {
      omittedOpenIds.push(item.claimId);
      continue;
    }
    askUsed += cost;
    openIncluded.push(item);
  }

  // 弱证据不能单独支撑 GO：硬约束若只有弱/推断证据，升级成待确认项。
  for (const item of hardIncluded) {
    if (item.evidenceStrength === 'strong' || item.evidenceStrength === 'verified') continue;
    if (item.kind === 'conflict') continue; // 冲突自己已带 UNRESOLVED_CONFLICT
    if (openIncluded.some((open) => open.claimId === item.claimId)) continue;
    openIncluded.push({
      claimId: item.claimId,
      kind: 'weak-evidence',
      text: item.text,
      source: item.source,
      reasonCode: REASON.MISSING_EVIDENCE,
      eventId: item.eventId || null,
    });
  }

  // ---- 背景上下文 ----
  let background = [];
  let backgroundUsed = 0;
  let pack = null;
  if (typeof options.backgroundProvider === 'function' && bgCap >= 256) {
    try {
      pack = options.backgroundProvider(pocketDir, query, {
        maxChars: Math.min(bgCap, maxChars),
        maxItems: options.maxItems,
        changedFiles: snapshot.git.changedFiles,
        workingTree: snapshot.git,
        graph: snapshot.legacyGraph,
        useIndex: false,
      });
    } catch (e) {
      pack = null;
    }
  }
  if (pack) {
    for (const item of pack.items || []) {
      const line = renderBackground(item);
      const cost = charLength(line) + 1;
      if (backgroundUsed + cost > bgCap) break;
      backgroundUsed += cost;
      background.push(item);
    }
  }

  // ---- 判定 ----
  const stopCodes = [];
  const askCodes = [];

  if (quality && quality.blockers && quality.blockers.length > 0) {
    stopCodes.push(REASON.QUALITY_BLOCKER);
  }
  if (omittedConstraintIds.length > 0) {
    stopCodes.push(REASON.HARD_CONSTRAINT_OVER_BUDGET);
    stopCodes.push(REASON.HARD_CONSTRAINT_OMITTED);
  }
  if (options.expectedSnapshotId && options.expectedSnapshotId !== snapshot.snapshotId) {
    stopCodes.push(REASON.STALE_SNAPSHOT);
  }

  for (const item of hardIncluded) {
    if (item.reasonCode === REASON.UNRESOLVED_CONFLICT) askCodes.push(REASON.UNRESOLVED_CONFLICT);
  }
  for (const item of openIncluded) askCodes.push(item.reasonCode);

  // 完全没有记忆证据时不能给 GO：GO 的含义是"照这份记忆可以动手"，
  // 记忆为空时它只会变成一句空头保证。模板文件不算证据 —— 断言数为 0 就是 0。
  if (snapshot.ir.assertions.length === 0) {
    askCodes.push(REASON.MISSING_EVIDENCE);
    // 没有理由的 ASK 等于没说：把"为什么问"写进待确认项，人才知道下一步做什么。
    openIncluded.push({
      claimId: 'snapshot:no-claims',
      kind: 'no-memory',
      text: 'This pocket has no claim-bearing memory yet; there is nothing to verify a contract against.',
      source: 'ContextPocket/',
      reasonCode: REASON.MISSING_EVIDENCE,
      eventId: null,
    });
  }

  const reasonCodes = [];
  const pushCode = (code) => { if (reasonCodes.indexOf(code) === -1) reasonCodes.push(code); };
  for (const code of stopCodes) pushCode(code);
  for (const code of askCodes) pushCode(code);

  const verdict = stopCodes.length > 0 ? 'STOP' : askCodes.length > 0 ? 'ASK' : 'GO';

  // ---- 作用域：回执必须说清"哪些文件算相关" ----
  const scope = buildScope(snapshot, graph, hardIncluded, projectDir);

  // ---- 正文 ----
  const body = renderBody({
    task: query,
    snapshot,
    verdict,
    reasonCodes,
    hardConstraints: hardIncluded,
    openQuestions: openIncluded,
    background,
    omittedConstraintIds,
    omittedOpenIds,
    scope,
  });

  const receiptV1 = {
    schema: RECEIPT_SCHEMA,
    snapshotId: snapshot.snapshotId,
    projection: {
      ir: snapshot.projection.ir,
      graph: snapshot.projection.graph,
      contract: CONTRACT_SCHEMA,
    },
    git: {
      head: snapshot.git.head,
      branch: snapshot.git.branch,
      dirty: snapshot.git.dirty,
      changedFilesHash: snapshot.git.changedFilesHash,
    },
    memoryDigest: snapshot.memoryDigest,
    constraints: hardIncluded.map((item) => ({
      claimId: item.claimId,
      source: item.source,
      state: item.state,
    })),
    omittedConstraintIds: omittedConstraintIds.slice().sort(),
    scope: {
      memory: scope.memory,
      files: scope.files,
    },
    verdict,
    reasonCodes,
    bodySha256: sha256(body),
  };

  // 回执 v2：在 v1 之上追加图身份（`graphRoot` / `leafCount` / 逐节点证明），
  // v1 的字段一个都不动 —— 3.6 起写出的 `.ctxpack.md` 仍然可验证。
  //
  // 三条口径写死在这里，别在别处另算：
  //   - 被证明的图就是**本次用来算作用域的那张图**。调用方注入 `options.graph`
  //     时被证明的就是注入的图，所以不许把假设图（hypothesis overlay）传进来；
  //   - `verification.level = 'constructed'`：图是本次进程从源派生的，节点与叶
  //     一一对应。不是从缓存读进来复算的 `deep`，也不是只验段 crc 的 `segment-crc+root`；
  //   - `prevReceiptHash` 恒为 `null`：现在没有回执账本，链上的上一节不存在。
  //     造一个假链比不写链更坏 —— 验证方会以为它连着某份历史回执。
  const receipt = upgradeReceipt(receiptV1, {
    graph,
    proofNodeIds: receiptProofNodeIds(hardIncluded, graph),
    prevReceiptHash: null,
    verification: { level: 'constructed', nodeLeavesChecked: true },
  });

  return {
    schema: CONTRACT_SCHEMA,
    task: query,
    snapshotId: snapshot.snapshotId,
    projection: receipt.projection,
    verdict,
    reasonCodes,
    hardConstraints: hardIncluded,
    openQuestions: openIncluded,
    background,
    closedConstraints: found.closedConstraints,
    omittedConstraintIds,
    omittedOpenQuestionIds: omittedOpenIds,
    budget: {
      unit: 'Unicode code points',
      max: maxChars,
      hardCap,
      hardUsed,
      askCap,
      askUsed,
      backgroundCap: bgCap,
      backgroundUsed,
      totalUsed: charLength(body),
      hardRatio,
    },
    quality: quality ? { ok: quality.ok, blockers: quality.summary.blockers, advisories: quality.summary.advisories } : null,
    scope,
    receipt,
    body,
    text: renderCtxpack(body, receipt),
  };
}

/**
 * 作用域规则（显式、可审计，不靠文件名猜）：
 *   - memory：口袋根目录下所有 Markdown（记忆真值，任何变化都让回执失效）；
 *   - files：被"支撑当前硬约束的事件"直接 affect 到的仓库文件（含其当前哈希）。
 * 其余工作树变化属于 out-of-scope，验证时列出但不判定失效。
 */
function buildScope(snapshot, graph, hardConstraints, projectDir) {
  const memory = snapshot.sources
    .map((source) => ({ path: source.path, sha256: source.sha256 }))
    .sort((a, b) => compareStrings(a.path, b.path));

  const eventIds = new Set();
  for (const item of hardConstraints) {
    if (item.eventId) eventIds.add('event:' + item.eventId);
  }
  const files = new Map();
  for (const edge of graph.edges) {
    if (edge.type !== 'affects' || !eventIds.has(edge.from)) continue;
    if (edge.to.indexOf('file:') !== 0) continue;
    const rel = edge.to.slice(5);
    if (files.has(rel)) continue;
    files.set(rel, { path: rel, sha256: hashRepoFile(projectDir, rel) });
  }
  return {
    memory,
    files: [...files.values()].sort((a, b) => compareStrings(a.path, b.path)),
  };
}

function renderBody(input) {
  const lines = [];
  lines.push(`# Context Contract · ${input.task}`);
  lines.push('');
  lines.push(`> Verdict: **${input.verdict}**`);
  lines.push(`> Reasons: ${input.reasonCodes.length > 0 ? input.reasonCodes.join(', ') : '(none)'}`);
  lines.push(`> Snapshot: ${input.snapshot.snapshotId}`);
  lines.push(`> Memory digest: ${input.snapshot.memoryDigest}`);
  lines.push(`> Git: ${input.snapshot.git.head ? input.snapshot.git.head.slice(0, 12) : '(no commit)'}` +
    ` · ${input.snapshot.git.branch || '(no branch)'} · ${input.snapshot.git.dirty ? 'dirty' : 'clean'}` +
    ` · ${input.snapshot.git.changedFiles.length} changed file(s)`);
  lines.push('');
  lines.push('## Hard constraints');
  lines.push('');
  if (input.hardConstraints.length === 0) {
    lines.push('(none recorded)');
  } else {
    input.hardConstraints.forEach((item) => lines.push(renderConstraint(item)));
  }
  if (input.omittedConstraintIds.length > 0) {
    lines.push('');
    lines.push(`> ⚠ ${input.omittedConstraintIds.length} hard constraint(s) exceeded the hard-constraint budget and were omitted:`);
    for (const id of input.omittedConstraintIds) lines.push(`> - ${id}`);
  }
  lines.push('');
  lines.push('## Open questions');
  lines.push('');
  if (input.openQuestions.length === 0) {
    lines.push('(none)');
  } else {
    for (const item of input.openQuestions) lines.push(renderOpen(item));
  }
  if (input.omittedOpenIds.length > 0) {
    lines.push('');
    lines.push(`> ${input.omittedOpenIds.length} open question(s) omitted by the ask-lane budget.`);
  }
  lines.push('');
  lines.push('## Background');
  lines.push('');
  if (input.background.length === 0) {
    lines.push('(none)');
  } else {
    for (const item of input.background) lines.push(renderBackground(item));
  }
  lines.push('');
  lines.push('## Scope');
  lines.push('');
  lines.push(`- memory: ${input.scope.memory.length} Markdown source(s)`);
  lines.push(`- files: ${input.scope.files.length} repo file(s) directly affected by these constraints`);
  lines.push('');
  lines.push('> A receipt proves completeness and drift, not that the memory is objectively true.');
  return lines.join('\n') + '\n';
}

/** 把回执内嵌到正文末尾，形成一份可携带的 .ctxpack.md。 */
function renderCtxpack(body, receipt) {
  // body 本身以换行结尾；这里不能再加一个空行，否则解析时切出的正文
  // 会比签名时多一个 "\n"，bodySha256 永远对不上。
  return body + '<!-- ' + RECEIPT_SCHEMA + '\n' +
    JSON.stringify(receipt, null, 2) + '\n-->\n';
}

const RECEIPT_BLOCK_RE = /<!--\s*contextpocket-receipt\/v1\s*\n([\s\S]*?)\n-->\s*$/;

/** 从 .ctxpack.md 里拆出正文与回执。格式不对就是 INVALID_RECEIPT，不猜。 */
function parseCtxpack(text) {
  const source = String(text || '');
  const match = RECEIPT_BLOCK_RE.exec(source);
  if (!match) return { ok: false, reasonCode: REASON.INVALID_RECEIPT, error: 'no embedded contextpocket-receipt/v1 block' };
  let receipt;
  try {
    receipt = JSON.parse(match[1]);
  } catch (e) {
    return { ok: false, reasonCode: REASON.INVALID_RECEIPT, error: 'receipt block is not valid JSON: ' + e.message };
  }
  if (!receipt || receipt.schema !== RECEIPT_SCHEMA) {
    return { ok: false, reasonCode: REASON.INVALID_RECEIPT, error: 'receipt schema must be ' + RECEIPT_SCHEMA };
  }
  const body = source.slice(0, match.index);
  return { ok: true, receipt, body };
}

/**
 * 验证一份 .ctxpack.md 是否仍然成立。
 *
 * 只回答一个问题：这份回执描述的快照，与当前仓库/记忆还是同一份吗？
 * 不回答"内容对不对" —— 那是人的责任。
 *
 * @param {string} pocketDir
 * @param {string} filePath .ctxpack.md 路径
 * @param {object} [options]
 * @param {string} [options.projectDir]
 */
function verifyCtxpack(pocketDir, filePath, options = {}) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (e) {
    return {
      ok: false,
      valid: false,
      verdict: 'STOP',
      reasonCodes: [REASON.INVALID_RECEIPT],
      error: 'cannot read ' + filePath,
    };
  }

  const parsed = parseCtxpack(raw);
  if (!parsed.ok) {
    return {
      ok: false,
      valid: false,
      verdict: 'STOP',
      reasonCodes: [parsed.reasonCode],
      error: parsed.error,
    };
  }

  const receipt = parsed.receipt;
  const reasonCodes = [];
  const drift = { body: false, memory: false, git: false, files: [], outOfScope: [] };

  // 1) 正文完整性
  if (sha256(parsed.body) !== receipt.bodySha256) {
    drift.body = true;
    reasonCodes.push(REASON.INVALID_RECEIPT);
  }

  // 2) 当前身份
  const projectDir = options.projectDir || getProjectRoot(pocketDir);
  const current = snapshotIdentity(pocketDir, { projectDir });

  if (receipt.memoryDigest !== current.memoryDigest) {
    drift.memory = true;
    reasonCodes.push(REASON.STALE_SNAPSHOT);
  }
  if ((receipt.git && receipt.git.head) !== current.git.head) {
    drift.git = true;
    reasonCodes.push(REASON.STALE_SNAPSHOT);
  }

  // 3) 作用域内的仓库文件
  const scopeFiles = (receipt.scope && receipt.scope.files) || [];
  const inScope = new Set();
  for (const entry of scopeFiles) {
    inScope.add(entry.path);
    const now = hashRepoFile(projectDir, entry.path);
    if (now !== entry.sha256) {
      drift.files.push({ path: entry.path, recorded: entry.sha256, current: now });
    }
  }
  if (drift.files.length > 0) reasonCodes.push(REASON.STALE_EVIDENCE);

  // 4) 工作树变化：作用域内的算漂移，作用域外的只报告
  // 正在被校验的 .ctxpack.md 自己不算证据：它是本次校验的对象，
  // 把它列成"无关变更"只会制造噪声（它就在仓库里躺着）。
  const selfRel = path.relative(projectDir, path.resolve(filePath)).replace(/\\/g, '/');
  const changed = current.git.changedFiles || [];
  for (const file of changed) {
    if (file === selfRel) continue;
    if (inScope.has(file)) {
      if (!drift.files.some((entry) => entry.path === file)) {
        drift.files.push({ path: file, recorded: null, current: 'changed' });
      }
    } else {
      drift.outOfScope.push(file);
    }
  }
  if (drift.files.some((entry) => entry.recorded === null) && reasonCodes.indexOf(REASON.STALE_EVIDENCE) === -1) {
    reasonCodes.push(REASON.STALE_EVIDENCE);
  }

  const unique = [];
  for (const code of reasonCodes) if (unique.indexOf(code) === -1) unique.push(code);
  const valid = unique.length === 0;

  return {
    ok: valid,
    valid,
    // 回执失效时判定必须是 STOP：旧契约不再代表当前状态，不能沿用原 GO/ASK。
    verdict: valid ? receipt.verdict : 'STOP',
    recordedVerdict: receipt.verdict,
    reasonCodes: unique,
    snapshotId: receipt.snapshotId,
    currentSnapshotId: current.snapshotId,
    drift,
    receipt,
  };
}

module.exports = {
  CONTRACT_SCHEMA,
  RECEIPT_SCHEMA,
  REASON,
  TAG_ALIASES,
  collectFindings,
  compileContract,
  verifyCtxpack,
  parseCtxpack,
  renderCtxpack,
  renderBody,
  hashRepoFile,
  DEFAULT_HARD_RATIO,
  DEFAULT_ASK_RATIO,
};
