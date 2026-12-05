'use strict';

/**
 * ContextPocket — Memory Diagnostics（3.7）
 *
 * 记忆会烂：来源文件被删了、同一个主题写了两条、两个结论互相打架、
 * ADR 明明 supersede 了旧的却没记下来。诊断命令负责把这些找出来。
 *
 * 它**只建议，不裁决**：
 *   - 每条建议都是一次可预览的文本改动（before/after 都来自当前文件原文）；
 *   - 全部走 memory-changeset 的 prepare → preview → apply；
 *   - apply 必须显式 approvedIds，并且有 base hash 校验与 hash-chain 账本；
 *   - 没有安全改法的发现只做 advisory，给出下一步命令，不硬凑一个改动。
 *
 * 为什么不自作主张：把一条 active 的知识改成 stale 会改变契约判定
 * （弱证据不能单独支撑 GO）。这种后果必须由人确认，工具不能替人签字。
 */

const fs = require('fs');
const path = require('path');

const { createSnapshot, canonicalJson, sha256 } = require('./memory-snapshot');
const { parseKnowledgeText, normalizeTopic } = require('./knowledge-core');
const { checkMemoryQuality } = require('./memory-quality');
const { reviewMemory } = require('./memory-ir');
const { prepareChangeSet, previewChangeSet } = require('./memory-changeset');
const graphQuery = require('./graph-query');

const FINDINGS_SCHEMA = 'memory-diagnostics-findings/v1';
const PROPOSAL_SCHEMA = 'memory-diagnostics-proposal/v1';

/** 同一份文件里，一个块只允许一条建议：两条改动会互相把 anchor 改坏。 */
const PRIORITY = ['orphan', 'contradiction', 'drift', 'duplicate'];

function compareStrings(a, b) {
  if (a === b) return 0;
  return String(a) < String(b) ? -1 : 1;
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch (e) {
    return null;
  }
}

/** 按标题切块，保留每块在原文里的绝对偏移 —— 建议要能精确落到一行上。 */
function blockSpans(text, headingPattern) {
  const spans = [];
  const regex = new RegExp(headingPattern.source, 'gm');
  let match;
  while ((match = regex.exec(text)) !== null) {
    spans.push({ start: match.index, key: match[1] || match[0], heading: match[0] });
    if (regex.lastIndex === match.index) regex.lastIndex += 1;
  }
  for (let i = 0; i < spans.length; i++) {
    spans[i].end = i + 1 < spans.length ? spans[i + 1].start : text.length;
  }
  return spans;
}

/**
 * 在块内找一条元数据行，返回"从块首到该行末"的唯一锚点与替换后的文本。
 * before 必须唯一，否则 apply 会报 before_text_ambiguous —— 那还不如不提。
 */
function anchorForMetaLine(text, span, fieldPattern) {
  const block = text.slice(span.start, span.end);
  const regex = new RegExp('^([ \\t]*[-*][ \\t]*' + fieldPattern + '[ \\t]*:[ \\t]*)(.*)$', 'm');
  const match = regex.exec(block);
  if (!match) return null;
  const lineStart = span.start + match.index;
  const lineEnd = lineStart + match[0].length;
  const before = text.slice(span.start, lineEnd);
  if (text.split(before).length - 1 !== 1) {
    return { ambiguous: true, before };
  }
  return {
    before,
    prefix: match[1],
    value: match[2].trim(),
    replaceWith(nextValue) {
      return before.slice(0, before.length - match[0].length) + match[1] + nextValue;
    },
  };
}

function nodeExists(snapshot, id) {
  return ((snapshot.nodeGraph && snapshot.nodeGraph.nodes) || []).some((node) => node.id === id);
}

function existsInProject(projectDir, rel) {
  try {
    return fs.existsSync(path.join(projectDir, rel));
  } catch (e) {
    return false;
  }
}

/** 知识来源里能落到磁盘上的那一类（file:xxx）。 */
function fileSources(note) {
  return note.sources
    .filter((source) => /^file:/i.test(source))
    .map((source) => source.replace(/^file:/i, '').trim())
    .filter(Boolean);
}

/**
 * 扫描。只读：不写文件、不刷新缓存、不建索引。
 *
 * @param {string} pocketDir
 * @param {object} [options]
 * @param {object} [options.snapshot] 复用调用方的快照
 * @returns {object}
 */
function scan(pocketDir, options = {}) {
  const snapshot = options.snapshot || createSnapshot(pocketDir);
  const projectDir = snapshot.projectDir || options.projectDir;
  const changed = new Set(((snapshot.git && snapshot.git.changedFiles) || []).map((file) => file.toLowerCase()));
  const findings = [];
  const push = (finding) => {
    findings.push(Object.assign({
      id: 'memory-diagnostics:' + sha256(canonicalJson([finding.category, finding.kind, finding.subject || null, finding.message])).slice(7, 23),
      suggestion: null,
      action: 'advisory',
      nextStep: null,
    }, finding));
  };

  // ---- 1. 知识条目：孤儿来源 / 漂移 / 重复主题 / 矛盾 ----
  const knowledgeText = readText(path.join(pocketDir, 'knowledge.md'));
  if (knowledgeText !== null) {
    const knowledge = parseKnowledgeText(knowledgeText);
    const spans = blockSpans(knowledgeText, /^##\s+(K-?\d+)\s*·/);
    const spanById = new Map(spans.map((span) => [span.key, span]));
    const activeByTopic = new Map();

    for (const note of knowledge.notes) {
      const candidates = [];
      const missing = fileSources(note).filter((rel) => !existsInProject(projectDir, rel));
      const drifted = fileSources(note).filter((rel) => changed.has(rel.toLowerCase()));

      if (note.status === 'active' && missing.length > 0) {
        candidates.push({
          category: 'orphan',
          kind: 'knowledge-orphan-source',
          severity: 'warning',
          message: note.id + ' cites ' + missing.join(', ') + ', which no longer exists on disk',
          evidence: ['knowledge.md#' + note.id],
          field: 'Status',
          value: 'stale',
          rationale: 'Sources that no longer exist cannot back an active note; mark it stale until the evidence is restored or replaced.',
        });
      }
      if (note.status === 'active' && note.conflicts.length > 0 && note.confidence !== 'disputed') {
        candidates.push({
          category: 'contradiction',
          kind: 'knowledge-declared-conflict',
          severity: 'warning',
          message: note.id + ' declares a conflict with ' + note.conflicts.join(', ') + ' but is still marked confirmed',
          evidence: ['knowledge.md#' + note.id],
          field: 'Confidence',
          value: 'disputed',
          rationale: 'A note that declares a conflict cannot also claim confirmed confidence; downgrade it so the contract asks instead of asserting.',
        });
      }
      if (note.status === 'active' && drifted.length > 0) {
        candidates.push({
          category: 'drift',
          kind: 'knowledge-source-changed',
          severity: 'info',
          message: note.id + ' depends on ' + drifted.join(', ') + ', which changed in the current working tree',
          evidence: ['knowledge.md#' + note.id],
          field: 'Status',
          value: 'stale',
          rationale: 'A source file changed after this note was recorded; mark it stale until someone confirms the note still holds.',
        });
      }
      if (note.status === 'active' && note.topic) {
        const key = normalizeTopic(note.topic);
        if (activeByTopic.has(key)) {
          const other = activeByTopic.get(key);
          candidates.push({
            category: 'duplicate',
            kind: 'knowledge-duplicate-topic',
            severity: 'warning',
            message: note.id + ' and ' + other + ' share the active topic "' + key + '"',
            evidence: ['knowledge.md#' + note.id, 'knowledge.md#' + other],
            field: 'Status',
            value: 'stale',
            rationale: 'Two active notes on one topic make retrieval non-deterministic; retire the older one once the newer supersedes it.',
          });
        } else {
          activeByTopic.set(key, note.id);
        }
      }

      if (candidates.length === 0) continue;
      candidates.sort((a, b) => PRIORITY.indexOf(a.category) - PRIORITY.indexOf(b.category));
      const chosen = candidates[0];
      const span = spanById.get(note.id);
      const anchor = span ? anchorForMetaLine(knowledgeText, span, chosen.field) : null;
      for (const candidate of candidates) {
        const isChosen = candidate === chosen;
        push({
          category: candidate.category,
          kind: candidate.kind,
          severity: candidate.severity,
          subject: { file: 'knowledge.md', nodeId: 'k:' + note.id },
          message: candidate.message,
          evidence: candidate.evidence,
          suggestion: isChosen && anchor && !anchor.ambiguous ? {
            file: 'knowledge.md',
            field: candidate.field,
            from: anchor.value,
            to: candidate.value,
            before: anchor.before,
            after: anchor.replaceWith(candidate.value),
            rationale: candidate.rationale,
            evidence: candidate.evidence,
          } : null,
          action: isChosen && anchor && !anchor.ambiguous ? 'changeset' : 'advisory',
          nextStep: isChosen && anchor && !anchor.ambiguous ? 'review --changeset <file> --apply --approve <id>' : 'edit knowledge.md by hand',
        });
      }
      if (!anchor) {
        const last = findings[findings.length - 1];
        if (last) last.reason = 'no-' + chosen.field.toLowerCase() + '-line';
      } else if (anchor.ambiguous) {
        const last = findings[findings.length - 1];
        if (last) last.reason = 'anchor-not-unique';
      }
    }
  }

  // ---- 2. 知识链：被 supersede 的条目还挂着 active ----
  // ADR 的 Supersedes 字段就是 supersedes 边的来源，两边不可能不一致，
  // 所以这里查的是知识链：K2 声明 Supersedes: K1，但 K1 仍是 active。
  if (knowledgeText !== null) {
    const knowledge = parseKnowledgeText(knowledgeText);
    const spans = blockSpans(knowledgeText, /^##\s+(K-?\d+)\s*·/);
    const spanById = new Map(spans.map((span) => [span.key, span]));
    const byId = new Map(knowledge.notes.map((note) => [note.id, note]));
    for (const note of knowledge.notes) {
      for (const target of note.supersedes) {
        const superseded = byId.get(target);
        if (!superseded || superseded.status !== 'active') continue;
        const span = spanById.get(target);
        const anchor = span ? anchorForMetaLine(knowledgeText, span, 'Status') : null;
        const patchable = anchor && !anchor.ambiguous;
        push({
          category: 'contradiction',
          kind: 'knowledge-superseded-still-active',
          severity: 'warning',
          subject: { file: 'knowledge.md', nodeId: 'k:' + target },
          message: note.id + ' supersedes ' + target + ', but ' + target + ' is still marked active',
          evidence: ['knowledge.md#' + note.id, 'knowledge.md#' + target],
          suggestion: patchable ? {
            file: 'knowledge.md',
            field: 'Status',
            from: anchor.value,
            to: 'superseded',
            before: anchor.before,
            after: anchor.replaceWith('superseded'),
            rationale: 'A superseded note that stays active is retrieved as if it were still true; mark it superseded so only the current note answers.',
            evidence: ['knowledge.md#' + note.id, 'knowledge.md#' + target],
          } : null,
          action: patchable ? 'changeset' : 'advisory',
          nextStep: patchable ? 'review --changeset <file> --apply --approve <id>' : 'edit knowledge.md by hand',
          reason: patchable ? null : 'anchor-not-unique',
        });
      }
    }
  }

  // ---- 3. 孤儿文件：code-map 里写着、磁盘上没有 ----
  const fileNodes = ((snapshot.nodeGraph && snapshot.nodeGraph.nodes) || [])
    .filter((node) => node.type === 'File');
  for (const node of fileNodes) {
    const rel = node.id.slice(5);
    if (existsInProject(projectDir, rel)) continue;
    push({
      category: 'orphan',
      kind: 'code-map-orphan-file',
      severity: 'info',
      subject: { file: 'code-map.md', nodeId: node.id },
      message: rel + ' is still listed in the project graph but no longer exists on disk',
      evidence: ['code-map.md'],
      // 树状 code-map 的一行改动会把缩进与兄弟节点一起弄坏，
      // 这里给命令而不是硬凑一个 before/after。
      nextStep: 'code-map update (interactive) or edit code-map.md by hand',
    });
  }

  // ---- 4. 图结构问题：悬挂边 ----
  // 不报环：`event --affects--> file` 与 `file --affects--> event`（last-changed）
  // 天然互为反向，几乎每个真实口袋都有。把它当成"记忆矛盾"只会淹掉真问题 ——
  // 环的判定归 `graph lint`，这里只管"边指向了不存在的节点"这种硬损坏。
  const lint = graphQuery.lint(pocketDir, { graph: snapshot.nodeGraph });
  for (const issue of lint.issues) {
    if (issue.code !== 'dangling-edge') continue;
    push({
      category: 'orphan',
      kind: 'graph-dangling-edge',
      severity: 'warning',
      subject: { nodeId: issue.edge.from },
      message: 'edge ' + issue.edge.from + ' -' + issue.edge.type + '-> ' + issue.edge.to + ' points at a missing node',
      evidence: [],
      nextStep: 'graph rebuild',
    });
  }

  // ---- 5. 结构与质量：阻塞项只给下一步，不自动改 ----
  const quality = options.qualityReport || checkMemoryQuality(pocketDir, { snapshot });
  for (const blocker of quality.blockers) {
    push({
      category: 'contradiction',
      kind: 'quality-blocker',
      severity: 'error',
      subject: { file: blocker.file || null },
      message: blocker.message,
      evidence: [],
      nextStep: blocker.category === 'reference-integrity' ? 'repair --dry-run then repair' : 'verify',
    });
  }
  const review = options.reviewReport || reviewMemory(pocketDir, { snapshot });
  for (const finding of review.findings) {
    if (finding.type !== 'possible_conflict' && finding.type !== 'related_file_changed_later') continue;
    push({
      category: finding.type === 'possible_conflict' ? 'contradiction' : 'drift',
      kind: 'review-' + finding.type,
      severity: 'info',
      subject: { file: null, nodeId: null },
      message: finding.message,
      evidence: finding.source ? [finding.source] : [],
      nextStep: 'review --check',
    });
  }

  findings.sort((a, b) => compareStrings(a.category, b.category) ||
    compareStrings(a.kind, b.kind) ||
    compareStrings(a.id, b.id));

  // 同一个锚点只能有一条建议：两条改动共用同一段 before 文本时，
  // 第一条应用之后第二条就再也匹配不上 —— 预览会红，不如当场降级为 advisory。
  const claimedAnchors = new Set();
  for (const finding of findings) {
    if (!finding.suggestion) continue;
    const key = finding.suggestion.file + '\u0000' + finding.suggestion.before;
    if (claimedAnchors.has(key)) {
      finding.suggestion = null;
      finding.action = 'advisory';
      finding.reason = 'anchor-already-suggested';
      finding.nextStep = finding.nextStep || 'review the related finding first';
      continue;
    }
    claimedAnchors.add(key);
  }

  const counts = {
    findings: findings.length,
    byCategory: {},
    suggestable: findings.filter((finding) => finding.suggestion).length,
    advisory: findings.filter((finding) => !finding.suggestion).length,
  };
  for (const finding of findings) {
    counts.byCategory[finding.category] = (counts.byCategory[finding.category] || 0) + 1;
  }

  return {
    schema: FINDINGS_SCHEMA,
    ok: true,
    snapshotId: snapshot.snapshotId,
    findings,
    counts,
  };
}

/**
 * 生成可审批的 ChangeSet。
 *
 * 只做 prepare + preview，绝不 apply —— apply 是人的动作，入口在 `review --changeset`。
 *
 * @param {string} pocketDir
 * @param {object} [options]
 * @param {string} [options.now] 固定 createdAt（可复现）
 */
function propose(pocketDir, options = {}) {
  const report = options.report || scan(pocketDir, options);
  const suggestions = report.findings.filter((finding) => finding.suggestion);

  if (suggestions.length === 0) {
    return {
      schema: PROPOSAL_SCHEMA,
      ok: true,
      snapshotId: report.snapshotId,
      findings: report.findings,
      counts: report.counts,
      changeSet: null,
      preview: null,
      message: 'No suggestable change: every finding needs a human decision or a command.',
    };
  }

  const changes = suggestions.map((finding) => ({
    file: finding.suggestion.file,
    before: finding.suggestion.before,
    after: finding.suggestion.after,
    rationale: finding.suggestion.rationale,
    evidence: finding.suggestion.evidence,
  }));

  // 确定性 ID：同一份建议永远得到同一个 ChangeSet id，便于对账与复跑。
  const id = 'cs-memory-diagnostics-' + sha256(canonicalJson(changes.map((change) => [change.file, change.before, change.after]))).slice(7, 23);
  const changeSet = prepareChangeSet(pocketDir, changes, {
    id,
    createdAt: options.now || new Date().toISOString(),
  });
  const preview = previewChangeSet(pocketDir, changeSet);

  return {
    schema: PROPOSAL_SCHEMA,
    ok: preview.ready,
    snapshotId: report.snapshotId,
    findings: report.findings,
    counts: report.counts,
    changeSet,
    preview,
    message: preview.ready
      ? 'Preview only. Apply with: review --changeset <file> --apply --approve ' + changeSet.changes.map((change) => change.id).join(',')
      : 'The proposal is blocked; resolve the problems before applying.',
  };
}

module.exports = {
  FINDINGS_SCHEMA,
  PROPOSAL_SCHEMA,
  scan,
  propose,
  // 纯函数导出给单元测试：锚点必须是唯一的，否则建议不该存在。
  blockSpans,
  anchorForMetaLine,
};
