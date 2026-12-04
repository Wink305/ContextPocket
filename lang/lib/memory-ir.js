'use strict';

const crypto = require('crypto');
const path = require('path');
const { parseLogAll, parseLogText, parseRequirements, parseDecisions } = require('./parser');
const { readFileSafe } = require('./core');
const { deriveLinks } = require('./links-core');
const { parseKnowledgeText } = require('./knowledge-core');
const { checkConflicts } = require('./query');

const IR_SCHEMA = 'memory-ir/2';
const CLAIM_SECTIONS = [
  ['Decisions & Constraints', 'decision'],
  ['Pitfalls', 'pitfall'],
  ['Uncertain', 'uncertainty'],
];

function stableId(parts) {
  return crypto.createHash('sha256').update(parts.join('\0'), 'utf8').digest('hex').slice(0, 20);
}

function citation(source, anchor) {
  return `${source}${anchor ? `#${anchor}` : ''}`;
}

function addAssertion(assertions, node, claim) {
  const text = String(claim.text || '').trim();
  if (!text) return;
  const source = citation(claim.source, claim.anchor);
  assertions.push({
    id: 'claim:' + stableId([claim.kind, source, claim.section, String(claim.ordinal), text]),
    kind: claim.kind,
    text,
    source,
    node,
    section: claim.section,
    recordedAt: claim.recordedAt === undefined ? null : claim.recordedAt,
    validFrom: claim.validFrom === undefined ? null : claim.validFrom,
    validTo: claim.validTo === undefined ? null : claim.validTo,
    status: claim.status || 'undeclared',
    confidence: claim.confidence || null,
    scope: claim.scope || 'pocket',
    recordedOn: claim.recordedOn || null,
    validFromOn: claim.validFromOn || null,
    validToOn: claim.validToOn || null,
    evidence: claim.evidence || [],
  });
}

function usefulLines(lines) {
  return (lines || []).map((line) => String(line).replace(/^\s*[-*]\s*/, '').trim()).filter(Boolean);
}

function attachLineage(assertions, relations, dateForTurn) {
  const lineageByNode = new Map();
  for (const relation of relations) {
    const isCorrection = relation.type === 'references' && ['corrects', 'fix'].includes(relation.via);
    if (!isCorrection && relation.type !== 'supersedes') continue;
    const entry = {
      type: isCorrection ? relation.via : relation.type,
      from: relation.from,
      to: relation.to,
      source: citation(relation.source, relation.tId === null || relation.tId === undefined ? null : `T${relation.tId}`),
      recordedAt: relation.recordedAt === undefined ? null : relation.recordedAt,
      validFrom: relation.validFrom === undefined ? null : relation.validFrom,
      validTo: relation.validTo === undefined ? null : relation.validTo,
    };
    for (const nodeId of [relation.from, relation.to]) {
      if (!lineageByNode.has(nodeId)) lineageByNode.set(nodeId, []);
      lineageByNode.get(nodeId).push(entry);
    }
  }
  for (const assertion of assertions) {
    const lineage = lineageByNode.get(assertion.node) || [];
    assertion.lineage = lineage.slice().sort((a, b) =>
      String(a.source).localeCompare(String(b.source)) || a.type.localeCompare(b.type)
    );
    const correction = lineage
      .filter((entry) => entry.to === assertion.node && ['corrects', 'fix'].includes(entry.type))
      .sort((a, b) => Number(a.recordedAt || 0) - Number(b.recordedAt || 0))[0];
    if (correction) {
      if (correction.recordedAt !== null && correction.recordedAt !== undefined &&
          (assertion.validTo === null || assertion.validTo === undefined ||
           correction.recordedAt < assertion.validTo)) {
        assertion.validTo = correction.recordedAt;
        assertion.validToOn = dateForTurn(correction.recordedAt);
      }
      assertion.temporalState = 'corrected';
    } else if (lineage.some((entry) => entry.to === assertion.node && entry.type === 'supersedes')) {
      assertion.temporalState = 'superseded';
    } else if (assertion.validTo !== null && assertion.validTo !== undefined) {
      assertion.temporalState = 'ended';
    } else {
      assertion.temporalState = 'unspecified';
    }
  }
}

/**
 * 编译 Memory IR。
 *
 * @param {string} pocketDir
 * @param {object} [options]
 * @param {object} [options.snapshot] 统一证据快照；带上时直接复用其 IR，不再解析
 * @param {object} [options.graph] 已派生的 links 图；带上时不再重新 deriveLinks
 */
function compileMemoryIR(pocketDir, options = {}) {
  if (options.snapshot && options.snapshot.ir) return options.snapshot.ir;
  const log = parseLogAll(pocketDir);
  const requirements = parseRequirements(pocketDir);
  const decisions = parseDecisions(pocketDir);
  const archived = parseLogText(readFileSafe(path.join(pocketDir, 'log-archive.md')));
  const graph = options.graph || deriveLinks(pocketDir);
  const graphNodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const dateByTurn = new Map(log.blocks.map((block) => {
    const when = block.when;
    const date = when && (when.date || (when.from && String(when.from).slice(0, 10)));
    return [block.id, date || null];
  }));
  const dateForTurn = (tId) => {
    const id = Number(tId);
    return Number.isInteger(id) ? dateByTurn.get(id) || null : null;
  };
  const relations = graph.edges.map((edge) => ({
    from: edge.from,
    to: edge.to,
    type: edge.type,
    evidence: edge.evidence,
    source: edge.source,
    tId: edge.tId,
    recordedAt: edge.recordedAt,
    validFrom: edge.validFrom,
    validTo: edge.validTo,
    via: edge.via,
  }));
  const relationsByFrom = new Map();
  for (const relation of relations) {
    if (!relationsByFrom.has(relation.from)) relationsByFrom.set(relation.from, []);
    relationsByFrom.get(relation.from).push(relation);
  }
  const evidenceFor = (nodeId) => relationsByFrom.get(nodeId) || [];
  const assertions = [];

  for (const block of log.blocks) {
    const nodeId = `T${block.id}`;
    const node = graphNodes.get(nodeId) || {};
    for (const [section, kind] of CLAIM_SECTIONS) {
      const lines = usefulLines(block.sections && block.sections[section]);
      lines.forEach((text, index) => addAssertion(assertions, nodeId, {
        kind,
        text,
        source: block.source || (block.archived ? 'log-archive.md' : 'log.md'),
        anchor: nodeId,
        section,
        ordinal: index + 1,
        recordedAt: node.recordedAt === undefined ? block.id : node.recordedAt,
        validFrom: node.validFrom === undefined ? block.id : node.validFrom,
        validTo: node.validTo,
        recordedOn: dateForTurn(node.recordedAt === undefined ? block.id : node.recordedAt),
        validFromOn: dateForTurn(node.validFrom === undefined ? block.id : node.validFrom),
        validToOn: dateForTurn(node.validTo),
        status: kind === 'uncertainty' ? 'declared_uncertain' : 'undeclared',
        evidence: evidenceFor(nodeId),
      }));
    }
  }

  for (const adr of decisions.adrs) {
    const nodeId = `adr:ADR-${adr.id}`;
    const node = graphNodes.get(nodeId) || {};
    if (adr.decision) {
      addAssertion(assertions, nodeId, {
        kind: 'decision',
        text: adr.decision,
        source: 'decisions.md',
        anchor: `ADR-${adr.id}`,
        section: 'Decision',
        ordinal: 1,
        recordedAt: node.recordedAt === undefined ? adr.createdAt : node.recordedAt,
        validFrom: node.validFrom === undefined ? adr.createdAt : node.validFrom,
        validTo: node.validTo,
        recordedOn: dateForTurn(node.recordedAt === undefined ? adr.createdAt : node.recordedAt),
        validFromOn: dateForTurn(node.validFrom === undefined ? adr.createdAt : node.validFrom),
        validToOn: dateForTurn(node.validTo),
        status: node.validTo === null || node.validTo === undefined ? 'current' : 'superseded',
        evidence: evidenceFor(nodeId),
      });
    }
  }

  for (const req of requirements.items) {
    const nodeId = `req:R${req.id}`;
    const node = graphNodes.get(nodeId) || {};
    addAssertion(assertions, nodeId, {
      kind: 'requirement',
      text: req.text,
      source: 'requirements.md',
      anchor: `R${req.id}`,
      section: 'Requirement',
      ordinal: 1,
      recordedAt: req.openedAt,
      validFrom: req.openedAt,
      validTo: req.completedAt,
      recordedOn: dateForTurn(req.openedAt),
      validFromOn: dateForTurn(req.openedAt),
      validToOn: dateForTurn(req.completedAt),
      status: req.uncertain ? 'declared_uncertain' : String(req.status || 'undeclared').toLowerCase(),
      evidence: evidenceFor(nodeId),
    });
  }

  const knowledgeText = readFileSafe(path.join(pocketDir, 'knowledge.md')) || '';
  const knowledge = parseKnowledgeText(knowledgeText);
  for (const note of knowledge.notes) {
    const nodeId = `k:${note.id}`;
    const node = graphNodes.get(nodeId) || {};
    for (const section of ['Facts', 'Decisions', 'How-to', 'Pitfalls', 'Open questions']) {
      const lines = usefulLines(note.sections[section]);
      lines.forEach((text, index) => addAssertion(assertions, nodeId, {
        kind: section === 'Open questions' ? 'uncertainty' : 'knowledge',
        text,
        source: 'knowledge.md',
        anchor: note.id,
        section,
        ordinal: index + 1,
        recordedAt: node.recordedAt,
        validFrom: node.validFrom,
        validTo: node.validTo,
        recordedOn: note.updated || dateForTurn(node.recordedAt),
        validFromOn: dateForTurn(node.validFrom),
        validToOn: dateForTurn(node.validTo),
        status: section === 'Open questions' ? 'declared_uncertain' : (note.status || 'undeclared'),
        confidence: note.confidence || null,
        evidence: evidenceFor(nodeId),
      }));
    }
  }

  attachLineage(assertions, relations, dateForTurn);
  assertions.sort((a, b) => a.source.localeCompare(b.source) || a.section.localeCompare(b.section) || a.id.localeCompare(b.id));
  return {
    schema: IR_SCHEMA,
    sourceOfTruth: 'ContextPocket Markdown',
    assertions,
    relations,
    stats: {
      assertions: assertions.length,
      relations: relations.length,
      graphNodes: graph.nodes.length,
      archivedTurns: log.blocks.filter((block) => block.archived).length,
      knowledgeNotes: knowledge.notes.length,
    },
    nodes: graph.nodes.map((node) => ({
      id: node.id,
      type: node.type,
      source: node.source || null,
      archived: !!node.archived,
      validFrom: node.validFrom === undefined ? null : node.validFrom,
      validTo: node.validTo === undefined ? null : node.validTo,
    })),
    issues: {
      malformedLogIds: log.implausible,
      malformedKnowledge: knowledge.issues,
      orphanedKnownSources: findOrphanedKnownSources(knowledge.notes, graphNodes),
      archiveParseIssues: archived.implausible,
    },
  };
}

function findOrphanedKnownSources(notes, graphNodes) {
  const orphaned = [];
  for (const note of notes) {
    for (const source of note.sources) {
      let nodeId = null;
      if (/^T\d+$/.test(source)) nodeId = source;
      else if (/^ADR-\d+$/i.test(source)) nodeId = 'adr:' + source.toUpperCase();
      else if (/^R\d+$/i.test(source)) nodeId = 'req:' + source.toUpperCase();
      else if (/^(?:file|tag|pref):/i.test(source)) nodeId = source;
      if (nodeId && !graphNodes.has(nodeId)) orphaned.push({ note: note.id, source });
    }
  }
  return orphaned;
}

function reviewMemory(pocketDir, options = {}) {
  const ir = compileMemoryIR(pocketDir, { snapshot: options.snapshot, graph: options.graph });
  const findings = [];
  const seen = new Set();
  const add = (finding) => {
    const id = 'review:' + stableId([finding.type, finding.source || '', finding.evidence || '', finding.message]);
    if (seen.has(id)) return;
    seen.add(id);
    findings.push(Object.assign({ id, certainty: 'suggestive' }, finding));
  };
  const nodes = new Map(ir.nodes.map((node) => [node.id, node]));

  for (const relation of ir.relations) {
    if (relation.type === 'references' && ['corrects', 'fix'].includes(relation.via) && /^T\d+$/.test(relation.to)) {
      const target = nodes.get(relation.to);
      add({
        type: 'explicit_correction',
        certainty: 'explicit',
        source: citation(target && target.source || 'log.md', relation.to),
        evidence: citation(relation.source, /^T\d+-fix$/.test(relation.from) ? relation.from : `T${relation.tId}`),
        message: `${relation.to} is explicitly corrected; preserve it as history and prefer the correction evidence.`,
      });
    }
    if (relation.type === 'supersedes' && relation.to.startsWith('adr:')) {
      add({
        type: 'decision_superseded',
        certainty: 'explicit',
        source: `decisions.md#${relation.to.slice(4)}`,
        evidence: citation(relation.source, `T${relation.tId}`),
        message: `${relation.to.slice(4)} is explicitly superseded by ${relation.from.slice(4)}.`,
      });
    }
  }

  for (const category of checkConflicts(pocketDir).categories) {
    for (const item of category.items) {
      if (item.benign) continue;
      add({
        type: 'possible_conflict',
        certainty: 'suggestive',
        severity: item.severity,
        source: 'ContextPocket/conflicts',
        evidence: item.detail || null,
        message: `${category.name}: ${item.message}`,
      });
    }
  }

  const filesByTurn = new Map();
  for (const relation of ir.relations) {
    if (relation.type !== 'modifies' || !/^T\d+$/.test(relation.from)) continue;
    if (!filesByTurn.has(relation.from)) filesByTurn.set(relation.from, new Set());
    filesByTurn.get(relation.from).add(relation.to);
  }
  for (const [turn, files] of filesByTurn) {
    const oldId = Number(turn.slice(1));
    const later = [];
    for (const [laterTurn, laterFiles] of filesByTurn) {
      if (Number(laterTurn.slice(1)) > oldId && [...files].some((file) => laterFiles.has(file))) later.push(laterTurn);
    }
    if (later.length > 0) {
      const latest = later.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).pop();
      const oldNode = nodes.get(turn);
      const latestNode = nodes.get(latest);
      const laterFiles = new Set((filesByTurn.get(latest) || []));
      const sharedFiles = [...files].filter((file) => laterFiles.has(file)).sort();
      add({
        type: 'related_file_changed_later',
        certainty: 'suggestive',
        source: citation(oldNode && oldNode.source || 'log.md', turn),
        evidence: citation(latestNode && latestNode.source || 'log.md', latest),
        files: sharedFiles,
        message: `${turn} shares modified files with later ${latest}; this suggests review, not staleness.`,
      });
    }
  }

  const changedFiles = new Set((options.changedFiles || [])
    .filter((file) => typeof file === 'string' && file.trim())
    .map((file) => file.replace(/\\/g, '/').toLowerCase()));
  if (changedFiles.size > 0) {
    for (const relation of ir.relations) {
      if (relation.type !== 'modifies' || !/^T\d+$/.test(relation.from) || !relation.to.startsWith('file:')) continue;
      const file = relation.to.slice(5);
      if (!changedFiles.has(file.toLowerCase())) continue;
      const node = nodes.get(relation.from);
      add({
        type: 'changed_code_file_linked_to_memory',
        certainty: 'suggestive',
        source: citation(node && node.source || 'log.md', relation.from),
        evidence: file,
        files: [file],
        message: `${file} changed in the selected Git diff and is linked to ${relation.from}; review the related memory if behavior changed.`,
      });
    }
  }

  for (const assertion of ir.assertions) {
    if (assertion.status === 'declared_uncertain') {
      add({
        type: 'declared_uncertainty',
        certainty: 'explicit',
        source: assertion.source,
        message: `${assertion.source} explicitly marks an item as uncertain.`,
      });
    }
    if (assertion.confidence === 'disputed') {
      add({
        type: 'declared_dispute',
        certainty: 'declared',
        source: assertion.source,
        message: `${assertion.source} marks this knowledge as disputed.`,
      });
    }
    if (['stale', 'superseded', 'draft'].includes(assertion.status)) {
      add({
        type: `declared_${assertion.status}`,
        certainty: 'declared',
        source: assertion.source,
        message: `${assertion.source} is marked ${assertion.status}.`,
      });
    }
  }

  for (const orphan of ir.issues.orphanedKnownSources) {
    add({
      type: 'missing_evidence_source',
      certainty: 'explicit',
      source: `knowledge.md#${orphan.note}`,
      evidence: orphan.source,
      message: `${orphan.note} cites ${orphan.source}, but that structured source does not exist.`,
    });
  }

  for (const malformed of ir.issues.malformedLogIds) {
    add({
      type: 'malformed_memory_id',
      certainty: 'explicit',
      source: `${malformed.source || 'log.md'}#L${malformed.line}`,
      message: `Unusable ${malformed.kind} id ${malformed.rawId} needs repair.`,
    });
  }
  for (const issue of ir.issues.malformedKnowledge) {
    add({
      type: 'malformed_knowledge',
      certainty: 'explicit',
      source: `knowledge.md#${issue.id || 'header'}`,
      message: issue.problem,
    });
  }
  for (const malformed of ir.issues.archiveParseIssues) {
    add({
      type: 'malformed_memory_id',
      certainty: 'explicit',
      source: `log-archive.md#L${malformed.line}`,
      message: `Unusable ${malformed.kind} id ${malformed.rawId} needs repair.`,
    });
  }

  findings.sort((a, b) => a.source.localeCompare(b.source) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
  return {
    schema: ir.schema,
    findings,
    summary: {
      findings: findings.length,
      explicit: findings.filter((finding) => finding.certainty === 'explicit').length,
      suggestive: findings.filter((finding) => finding.certainty === 'suggestive').length,
      declared: findings.filter((finding) => finding.certainty === 'declared').length,
      assertions: ir.stats.assertions,
    },
    issues: ir.issues,
  };
}

module.exports = { IR_SCHEMA, compileMemoryIR, reviewMemory };
