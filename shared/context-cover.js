'use strict';

/**
 * ContextPocket 4.0 M1 — 义务派生、覆盖与 `coverage-certificate/v1`。
 *
 * 这里只做**语法覆盖**：义务由受信任 Markdown/图确定性派生；匹配只认
 * eventId / anchor / path / test-verifies / edge，禁止关键词重叠、向量相似度与 LLM。
 * 证书不证明语义充分或答案正确；`assumptions` 必须显式写明。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { canonicalJson } = require('./memory-snapshot');
const { estimateTokens } = require('./budget');
const { parseAbsolute, parseRequirements, parseDecisions } = require('./parser');
const { collectFindings } = require('./context-contract');
const merkle = require('./merkle');
const prim = require('./graph-primitives');

const OBLIGATION_SCHEMA = 'obligation/v1';
const CERT_SCHEMA = 'coverage-certificate/v1';
const COVERAGE_ASSUMPTION = 'syntactic coverage only; not semantic sufficiency';
const RULESET = Object.freeze({
  id: 'context-cover',
  version: '1.0.0',
  rules: [
    'absolute.md entries -> redline P0',
    'requirements.md open -> requirement P1/P0',
    'decisions.md non-superseded -> decision P1',
    'state.md / [?] / [failure] -> open-question P1/P0',
    'ingested test verifies -> test P1/P0',
    'changed files -> change P2',
    'open Conflict / paired refutes -> conflict P0',
  ],
});

function sha256(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function sha256Of(obj) {
  return sha256(canonicalJson(obj));
}

const RULESET_HASH = sha256Of({ id: RULESET.id, version: RULESET.version, rules: RULESET.rules });
const TRUSTED_RULESET = { id: RULESET.id, version: RULESET.version, rulesHash: RULESET_HASH };

function coverError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function isObj(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function compareStr(a, b) {
  const sa = String(a === undefined || a === null ? '' : a);
  const sb = String(b === undefined || b === null ? '' : b);
  return sa === sb ? 0 : (sa < sb ? -1 : 1);
}

function safeFile(value) {
  return typeof value === 'string' && value && value.indexOf('\\') === -1
    && !value.startsWith('/') && value.split('/').indexOf('..') === -1;
}

function sourceHashFor(snapshot, pocketDir, file) {
  const found = (snapshot.sources || []).find((source) => source.path === file);
  if (found) return found.sha256;
  try {
    return sha256(fs.readFileSync(path.join(pocketDir, file), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'));
  } catch (e) {
    return sha256('');
  }
}

function makeAnchor(snapshot, pocketDir, pocket, file, block) {
  const anchor = { pocket, file, sourceHash: sourceHashFor(snapshot, pocketDir, file) };
  if (block !== undefined && block !== null && block !== '') anchor.block = String(block);
  return anchor;
}

function obligationId(kind, eventKey, matchValue) {
  return 'ob_' + crypto.createHash('sha256')
    .update(String(kind) + '\0' + String(eventKey) + '\0' + String(matchValue), 'utf8')
    .digest('hex').slice(0, 16);
}

function priorityRank(priority) {
  return priority === 'P0' ? 0 : priority === 'P1' ? 1 : 2;
}

function makeObligation(input) {
  const kind = input.kind;
  const eventKey = input.eventId || input.derivation || (input.file + '#' + input.matchValue);
  const id = obligationId(kind, eventKey, input.matchValue);
  const source = { pocket: input.pocket, file: input.file };
  if (input.eventId) source.eventId = input.eventId;
  if (input.derivation) source.derivation = input.derivation;
  return {
    schema: OBLIGATION_SCHEMA,
    id,
    kind,
    priority: input.priority,
    statement: input.statement,
    source,
    match: { by: input.matchBy, value: input.matchValue },
    threshold: input.threshold || { minStrength: 'weak', minSources: 1 },
    status: 'pending',
    dependsOn: input.dependsOn || [],
    proposedBy: 'human:context-cover',
  };
}

function fileFromSource(source) {
  const raw = String(source || '').split('#')[0];
  return safeFile(raw) ? raw : 'log.md';
}

/**
 * 从只读快照确定性派生义务集。模型提出的义务永远不进这里。
 */
function deriveObligations(pocketDir, snapshot, intent, options = {}) {
  const pocket = path.basename(pocketDir);
  const out = [];
  const seen = new Set();
  const add = (ob) => {
    const key = ob.kind + '\u0000' + (ob.source.eventId || ob.source.derivation || ob.match.value);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(ob);
  };

  // 1) absolute.md 红线 / [veto]：全局、P0。
  const absolute = parseAbsolute(pocketDir);
  for (const entry of absolute.entries || []) {
    const text = String(entry.content || entry.gist || '').trim();
    if (!text) continue;
    const value = 'absolute.md#T' + entry.tId;
    add(makeObligation({
      pocket, kind: 'redline', priority: 'P0', statement: text,
      file: 'absolute.md', derivation: value, matchBy: 'anchor', matchValue: value,
      threshold: { minStrength: 'weak', minSources: 1 },
    }));
  }

  // 2) requirements.md 仅 open；阻塞项 P0。
  const requirements = parseRequirements(pocketDir);
  for (const req of requirements.items || []) {
    if (String(req.status || '').toLowerCase() !== 'open') continue;
    const tags = (req.tags || []).map((tag) => String(tag).toLowerCase());
    const blocking = tags.indexOf('blocking') !== -1 || tags.indexOf('p0') !== -1
      || /blocking|阻塞/i.test(req.text || '');
    const value = 'requirements.md#R' + req.id;
    add(makeObligation({
      pocket, kind: 'requirement', priority: blocking ? 'P0' : 'P1',
      statement: req.text, file: 'requirements.md', derivation: value,
      matchBy: 'anchor', matchValue: value,
      threshold: { minStrength: 'weak', minSources: 1 },
    }));
  }

  // 3) decisions.md：未被 supersede 的 ADR。
  const decisions = parseDecisions(pocketDir);
  const superseded = new Set();
  for (const adr of decisions.adrs || []) {
    const match = String(adr.supersedes || '').match(/ADR-(\d+)/i);
    if (match) superseded.add(Number(match[1]));
  }
  for (const adr of decisions.adrs || []) {
    if (adr.implausibleId || superseded.has(Number(adr.id))) continue;
    const value = 'decisions.md#ADR-' + adr.id;
    add(makeObligation({
      pocket, kind: 'decision', priority: 'P1',
      statement: String(adr.decision || adr.title || '').trim(),
      file: 'decisions.md', derivation: value, matchBy: 'anchor', matchValue: value,
      threshold: { minStrength: 'weak', minSources: 1 },
    }));
  }

  // 4) 未决问题 / 阻塞。
  const found = collectFindings(pocketDir, snapshot, null, {});
  for (const item of found.openQuestions || []) {
    const text = String(item.text || '').trim();
    if (!text) continue;
    const blocking = /blocking|阻塞/i.test(text);
    const file = fileFromSource(item.source);
    const value = item.source || (file + '#open-question');
    add(makeObligation({
      pocket, kind: 'open-question', priority: blocking ? 'P0' : 'P1',
      statement: text, file, derivation: value, eventId: item.eventId || undefined,
      matchBy: 'anchor', matchValue: value,
      threshold: { minStrength: 'weak', minSources: 1 },
    }));
  }
  // 4b) IR 中声明的未决问题（例如 log 的 Uncertain 小节），即使没有事件级 tag 也派生。
  for (const assertion of (snapshot.ir && snapshot.ir.assertions) || []) {
    if (!assertion || assertion.kind !== 'uncertainty' || !assertion.text) continue;
    const text = String(assertion.text).trim();
    const blocking = /blocking|阻塞/i.test(text);
    const file = fileFromSource(assertion.source);
    const value = assertion.source || (file + '#open-question');
    add(makeObligation({
      pocket, kind: 'open-question', priority: blocking ? 'P0' : 'P1',
      statement: text, file, derivation: value, matchBy: 'anchor', matchValue: value,
      threshold: { minStrength: 'weak', minSources: 1 },
    }));
  }
  for (const item of found.hardConstraints || []) {
    if (item.kind !== 'conflict') continue;
    const text = String(item.text || '').trim();
    if (!text) continue;
    const file = fileFromSource(item.source);
    const value = item.source || 'conflicts';
    add(makeObligation({
      pocket, kind: 'conflict', priority: 'P0', statement: text,
      file, derivation: value, matchBy: 'anchor', matchValue: value,
      threshold: { minStrength: 'weak', minSources: 1 },
    }));
  }

  // 5) Test verifies 边（仅实际摄入/图边，声明不产生 verifies）。
  const graph = snapshot.nodeGraph || { nodes: [], edges: [] };
  const nodeById = new Map((graph.nodes || []).map((node) => [node.id, node]));
  for (const edge of graph.edges || []) {
    if (edge.type !== 'verifies') continue;
    const test = nodeById.get(edge.from);
    if (!test || test.type !== 'Test') continue;
    const value = test.id;
    const failed = test.status === 'failed' || test.status === 'failed-test';
    add(makeObligation({
      pocket, kind: 'test', priority: failed ? 'P0' : 'P1',
      statement: 'Test ' + String(test.label || test.id) + ' verifies ' + String(edge.to),
      file: safeFile(test.source) ? test.source : 'log.md',
      derivation: 'test-verifies:' + value, matchBy: 'test-verifies', matchValue: value,
      threshold: { minStrength: 'weak', minSources: 1 },
    }));
  }

  // 6) 变更文件：P2 仅上下文。
  const changed = options.changedFiles || (intent && intent.changedFiles) || (snapshot.git && snapshot.git.changedFiles) || [];
  for (const file of changed) {
    if (!safeFile(file)) continue;
    add(makeObligation({
      pocket, kind: 'change', priority: 'P2', statement: 'Changed file ' + file,
      file, derivation: 'changed-file:' + file, matchBy: 'path', matchValue: file,
      threshold: { minStrength: 'weak', minSources: 1 },
    }));
  }

  out.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || compareStr(a.id, b.id));
  return out;
}

// ============================================================
// 覆盖
// ============================================================

const STRENGTH_RANK = { weak: 1, imported: 1, inferred: 2, confirmed: 3, disputed: 0, hypothetical: 0 };

function matchesObligation(ob, node) {
  const ref = node.origin && node.origin.ref ? String(node.origin.ref) : '';
  const anchor = (node.anchors && node.anchors[0]) || {};
  const value = ob.match.value;
  switch (ob.match.by) {
    case 'anchor':
    case 'edge': {
      if (ref === value) return true;
      const anchorValue = anchor.file + (anchor.block ? '#' + anchor.block : '');
      return anchorValue === value || anchor.file === value;
    }
    case 'eventId':
      return ref === value || ref.indexOf(value) !== -1
        || (Array.isArray(node.anchors) && node.anchors.some((a) => a.eventId === value || a.block === value));
    case 'path':
      return anchor.file === value || ref === value || ref === 'file:' + value;
    case 'test-verifies':
      return ref === value || anchor.file === value || anchor.block === value;
    default:
      return false;
  }
}

function coverObligations(obligations, nodes, options = {}) {
  const acceptGaps = options.acceptGaps || {};
  const updated = [];
  const discharges = [];
  const covered = [];
  const missing = [];
  const sortedNodes = (nodes || []).slice().sort((a, b) => compareStr(a.id, b.id));

  for (const ob of obligations) {
    const minStrength = (ob.threshold && ob.threshold.minStrength) || 'weak';
    const need = STRENGTH_RANK[minStrength] === undefined ? 1 : STRENGTH_RANK[minStrength];
    const candidates = sortedNodes.filter((node) => matchesObligation(ob, node));
    const strongEnough = candidates.filter((node) => (STRENGTH_RANK[node.strength] || 0) >= need);
    let status;
    let proof;
    let by = [];
    let missingReason = null;
    let missingDetail = '';
    let reason = 'direct-hit';
    if (strongEnough.length > 0) {
      status = 'covered';
      proof = strongEnough.some((node) => node.kind === 'symbol' || node.strength === 'weak') ? 'weak' : 'direct';
      by = strongEnough.map((node) => node.id).sort(compareStr);
      if (ob.kind === 'redline') reason = 'constraint-anchor';
      else if (ob.kind === 'test') reason = 'test-verifies';
      else if (ob.kind === 'decision') reason = 'decision-linked';
      else reason = 'direct-hit';
      covered.push({ obligationId: ob.id, nodes: strongEnough, reason, proof });
    } else if (acceptGaps[ob.id] && ob.priority !== 'P0') {
      status = 'debt';
      proof = 'debt';
      missingReason = 'no-evidence';
      missingDetail = 'accepted gap by ' + acceptGaps[ob.id].actor + ': ' + acceptGaps[ob.id].reason;
    } else if (candidates.length > 0) {
      status = 'gap';
      proof = 'gap';
      missingReason = 'unknown';
      missingDetail = 'matched evidence is weaker than threshold ' + minStrength;
    } else {
      status = 'gap';
      proof = 'gap';
      missingReason = 'no-evidence';
      missingDetail = 'no node matches ' + ob.match.by + '=' + ob.match.value;
    }
    const next = Object.assign({}, ob, { status });
    updated.push(next);
    discharges.push({ obligation: ob.id, by, proof });
    if (status !== 'covered') {
      missing.push({
        obligationId: ob.id,
        reason: missingReason || 'no-evidence',
        detail: missingDetail,
        resolvableBy: ob.source && ob.source.file ? ['expand:file:' + ob.source.file] : [],
        minimalSet: [],
      });
    }
  }
  return { obligations: updated, discharges, covered, missing };
}

// ============================================================
// 证书构建与验证
// ============================================================

function coverageSummary(obligations, coveredBy, missing) {
  const total = obligations.length;
  const covered = coveredBy.length;
  const miss = missing.length;
  return {
    total,
    covered,
    missing: miss,
    ratio: total === 0 ? { num: 0, den: 1 } : { num: covered, den: total },
  };
}

function verdictOf(obligations, missing) {
  if (missing.length === 0) return { verdict: 'complete', complete: true };
  if (missing.some((row) => row.reason === 'unknown')) return { verdict: 'unknown', complete: false };
  return { verdict: 'incomplete', complete: false };
}

function proofFromArtifact(artifact) {
  return {
    kind: 'inclusion',
    nodeId: artifact.nodeId,
    leafHash: artifact.leafHash,
    index: artifact.index,
    siblings: artifact.siblings,
    leafCount: artifact.leafCount,
  };
}

function graphNodeIdForNode(node, graph) {
  const ref = node.origin && node.origin.ref ? String(node.origin.ref) : '';
  const nodes = (graph && graph.nodes) || [];
  if (ref && nodes.some((item) => item.id === ref)) return ref;
  const anchor = (node.anchors && node.anchors[0]) || {};
  if (anchor.file) {
    const eventId = 'event:' + (anchor.block || '');
    if (anchor.block && nodes.some((item) => item.id === eventId)) return eventId;
    const evidenceId = 'evidence:file:' + anchor.file;
    if (nodes.some((item) => item.id === evidenceId)) return evidenceId;
    const bySource = nodes.find((item) => item.source === anchor.file || (item.label && item.source === anchor.file));
    if (bySource) return bySource.id;
  }
  return null;
}

function buildCertificate(input) {
  const {
    obligations, covered, missing, frame, snapshot, taskId, queryDigest, generator,
  } = input;
  const graph = snapshot.nodeGraph || { nodes: [], edges: [] };
  const rootInfo = merkle.graphRootOf(graph);
  const coveredBy = [];
  for (const row of covered) {
    const node = row.nodes[0];
    const pageIndex = (frame.pages || []).findIndex((page) => (page.obligationIds || []).indexOf(row.obligationId) !== -1);
    const page = frame.pages[pageIndex];
    if (!page || pageIndex < 0) continue;
    const graphNodeId = graphNodeIdForNode(node, graph);
    if (!graphNodeId) continue;
    let proof = null;
    try {
      proof = proofFromArtifact(merkle.buildInclusionProof(graph, graphNodeId));
    } catch (e) {
      proof = null;
    }
    if (!proof) continue;
    coveredBy.push({
      obligationId: row.obligationId,
      anchor: node.anchors[0],
      pageIndex,
      framePageHash: page.contentHash,
      proof,
      reason: row.reason,
    });
  }
  const missingRows = missing.slice();
  const coveredIds = new Set(coveredBy.map((row) => row.obligationId));
  for (const row of covered) {
    if (coveredIds.has(row.obligationId)) continue;
    missingRows.push({
      obligationId: row.obligationId,
      reason: 'no-evidence',
      detail: 'covered node is not provable in the snapshot graph',
      resolvableBy: [],
      minimalSet: [],
    });
  }
  const coverage = coverageSummary(obligations, coveredBy, missingRows);
  const { verdict, complete } = verdictOf(obligations, missingRows);
  const cert = {
    schema: CERT_SCHEMA,
    frameId: frame.frameId,
    frameDigest: frame.frameDigest,
    taskId,
    queryDigest,
    snapshot: {
      sourceSnapshotHash: snapshot.memoryDigest,
      graphRoot: rootInfo.root,
      leafCount: rootInfo.leafCount,
    },
    ruleset: { id: TRUSTED_RULESET.id, version: TRUSTED_RULESET.version, rulesHash: TRUSTED_RULESET.rulesHash },
    generator: generator || { name: 'contextpocket/context-compiler', version: '4.0.0' },
    obligations,
    coveredBy,
    missing: missingRows,
    coverage,
    verdict,
    complete,
    cgl: 3,
    verificationLevel: 'snapshot-bound',
    assumptions: [COVERAGE_ASSUMPTION],
  };
  const digest = sha256Of(cert);
  return Object.assign({ certId: 'cert_' + digest.slice(7, 31) }, cert, { certDigest: digest });
}

function validateCertificate(doc) {
  const errors = [];
  const add = (code, message) => errors.push({ code, message });
  if (!isObj(doc)) return [{ code: 'NOT_OBJECT', message: 'certificate must be an object' }];
  if (doc.schema !== CERT_SCHEMA) add('SCHEMA', 'schema must be coverage-certificate/v1');
  if (typeof doc.certId !== 'string' || !/^cert_[0-9a-f]{24}$/.test(doc.certId)) add('BAD_ID', 'certId invalid');
  if (typeof doc.frameId !== 'string' || !/^frame_[0-9a-f]{24}$/.test(doc.frameId)) add('BAD_ID', 'frameId invalid');
  if (!/^sha256:[0-9a-f]{64}$/.test(String(doc.frameDigest))) add('BAD_HASH', 'frameDigest invalid');
  if (!/^task_[0-9a-f]{12}$/.test(String(doc.taskId))) add('BAD_ID', 'taskId invalid');
  if (!/^sha256:[0-9a-f]{64}$/.test(String(doc.queryDigest))) add('BAD_HASH', 'queryDigest invalid');
  if (!isObj(doc.snapshot) || !/^sha256:[0-9a-f]{64}$/.test(String(doc.snapshot.sourceSnapshotHash))
    || !/^sha256:[0-9a-f]{64}$/.test(String(doc.snapshot.graphRoot)) || !Number.isInteger(doc.snapshot.leafCount)) {
    add('BAD_HASH', 'snapshot invalid');
  }
  if (!isObj(doc.ruleset) || typeof doc.ruleset.rulesHash !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(doc.ruleset.rulesHash)) {
    add('BAD_HASH', 'ruleset invalid');
  }
  if (!isObj(doc.generator) || typeof doc.generator.name !== 'string' || typeof doc.generator.version !== 'string') {
    add('MISSING_FIELD', 'generator required');
  }
  if (!Array.isArray(doc.obligations)) add('FIELD_TYPE', 'obligations must be an array');
  if (!Array.isArray(doc.coveredBy)) add('FIELD_TYPE', 'coveredBy must be an array');
  if (!Array.isArray(doc.missing)) add('FIELD_TYPE', 'missing must be an array');
  if (isObj(doc.coverage)) {
    const c = doc.coverage;
    if (!Number.isInteger(c.total) || !Number.isInteger(c.covered) || !Number.isInteger(c.missing)
      || c.total !== (doc.obligations || []).length
      || c.covered !== (doc.coveredBy || []).length || c.missing !== (doc.missing || []).length
      || c.covered + c.missing !== c.total) add('COVERAGE_MISMATCH', 'coverage counters mismatch');
    if (!isObj(c.ratio) || !Number.isInteger(c.ratio.num) || !Number.isInteger(c.ratio.den) || c.ratio.den < 1) {
      add('RATIO_INVALID', 'ratio invalid');
    } else if (c.total === 0 && (c.ratio.num !== 0 || c.ratio.den !== 1)) add('RATIO_INVALID', 'empty ratio must be 0/1');
    else if (c.total > 0 && (c.ratio.num !== c.covered || c.ratio.den !== c.total)) add('RATIO_INVALID', 'ratio mismatch');
  } else add('COVERAGE_MISMATCH', 'coverage required');
  if (['complete', 'incomplete', 'unknown'].indexOf(doc.verdict) === -1) add('FIELD_TYPE', 'verdict invalid');
  if (typeof doc.complete !== 'boolean') add('FIELD_TYPE', 'complete must be boolean');
  if (doc.verdict === 'complete' && ((doc.missing || []).length > 0 || doc.complete !== true)) add('COVERAGE_OVERCLAIM', 'complete overclaim');
  if (doc.verdict !== 'complete' && doc.complete === true) add('COVERAGE_OVERCLAIM', 'complete=true requires complete verdict');
  if (!Array.isArray(doc.assumptions) || doc.assumptions.indexOf(COVERAGE_ASSUMPTION) === -1) {
    add('ASSUMPTION_MISSING', 'assumptions must state syntactic coverage only');
  }
  if (typeof doc.certDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(doc.certDigest)) add('BAD_HASH', 'certDigest invalid');
  else {
    const without = JSON.parse(JSON.stringify(doc));
    delete without.certId;
    delete without.certDigest;
    const expected = sha256Of(without);
    if (doc.certDigest !== expected) add('DIGEST_MISMATCH', 'certDigest mismatch');
    if (doc.certId !== 'cert_' + expected.slice(7, 31)) add('CERT_ID_MISMATCH', 'certId mismatch');
  }
  return errors;
}

/**
 * 独立验证：不信任证书自报的 complete/verdict，按契约七步重算。
 */
function verifyCertificate(cert, options = {}) {
  const errors = [];
  const fail = (code, message) => errors.push({ code, message });
  const shape = validateCertificate(cert);
  if (shape.length > 0) {
    const first = shape[0];
    const code = first.code === 'DIGEST_MISMATCH' || first.code === 'CERT_ID_MISMATCH' ? 'CERT_TAMPERED'
      : first.code === 'COVERAGE_OVERCLAIM' ? 'COVERAGE_OVERCLAIM' : first.code;
    return { ok: false, code, errors: shape, verificationLevel: 'self-contained' };
  }
  const trusted = options.ruleset || TRUSTED_RULESET;
  if (cert.ruleset.rulesHash !== trusted.rulesHash) fail('CERT_RULES_DRIFT', 'rulesHash is not trusted');
  if (options.frame) {
    if (cert.frameId !== options.frame.frameId || cert.frameDigest !== options.frame.frameDigest) {
      fail('CERT_FRAME_MISMATCH', 'certificate does not bind the supplied frame');
    }
    const frameSnapshot = options.frame.snapshot || {};
    if (frameSnapshot.sourceSnapshotHash !== cert.snapshot.sourceSnapshotHash
      || frameSnapshot.graphRoot !== cert.snapshot.graphRoot
      || frameSnapshot.leafCount !== cert.snapshot.leafCount) {
      fail('CERT_FRAME_MISMATCH', 'frame snapshot does not match certificate');
    }
  }
  if (options.snapshot) {
    const graph = options.snapshot.nodeGraph || { nodes: [], edges: [] };
    const rootInfo = merkle.graphRootOf(graph);
    if (rootInfo.root !== cert.snapshot.graphRoot || rootInfo.leafCount !== cert.snapshot.leafCount
      || options.snapshot.memoryDigest !== cert.snapshot.sourceSnapshotHash) {
      fail('CERT_STALE', 'snapshot changed since certificate was issued');
    }
  }
  for (const row of cert.coveredBy) {
    if (!row || !isObj(row.proof)) { fail('CERT_INVALID_PROOF', 'coveredBy proof missing'); continue; }
    if (!isObj(row.anchor) || !safeFile(row.anchor.file) || !/^sha256:[0-9a-f]{64}$/.test(String(row.anchor.sourceHash))) {
      fail('CERT_ANCHOR_MISMATCH', 'coveredBy anchor invalid');
    }
    const artifact = {
      schema: merkle.PROOF_SCHEMA,
      canonicalization: prim.CANONICALIZATION_VERSION,
      graphSchema: prim.GRAPH_SCHEMA,
      kind: 'inclusion',
      nodeId: row.proof.nodeId,
      root: cert.snapshot.graphRoot,
      leafCount: cert.snapshot.leafCount,
      index: row.proof.index,
      leafHash: row.proof.leafHash,
      siblings: row.proof.siblings,
    };
    const verified = merkle.verifyProofArtifact(artifact, cert.snapshot.graphRoot, row.proof.nodeId, {
      leafCount: cert.snapshot.leafCount,
    });
    if (!verified.ok) fail('CERT_INVALID_PROOF', 'coveredBy proof failed: ' + (verified.reason || verified.code));
  }
  if (options.frame) {
    const framePages = options.frame.pages || [];
    for (const row of cert.coveredBy) {
      const page = framePages[row.pageIndex];
      if (!page || page.contentHash !== row.framePageHash) {
        fail('CERT_INVALID_PROOF', 'framePageHash does not match frame page ' + row.pageIndex);
      }
    }
  }
  const recomputed = verdictOf(cert.obligations, cert.missing);
  if (cert.verdict !== recomputed.verdict || cert.complete !== recomputed.complete) {
    fail('COVERAGE_OVERCLAIM', 'verdict/complete do not match missing set');
  }
  if (cert.verdict === 'complete' && cert.missing.length > 0) fail('COVERAGE_OVERCLAIM', 'complete with missing');
  if (errors.length > 0) {
    return {
      ok: false,
      code: errors[0].code,
      errors,
      verificationLevel: options.snapshot || options.frame ? 'snapshot-bound' : 'self-contained',
    };
  }
  return {
    ok: true,
    verificationLevel: options.snapshot || options.frame ? 'snapshot-bound' : 'self-contained',
    coverage: cert.coverage,
    verdict: cert.verdict,
    complete: cert.complete,
  };
}

module.exports = {
  OBLIGATION_SCHEMA,
  CERT_SCHEMA,
  COVERAGE_ASSUMPTION,
  RULESET,
  TRUSTED_RULESET,
  RULESET_HASH,
  obligationId,
  makeObligation,
  makeAnchor,
  deriveObligations,
  matchesObligation,
  coverObligations,
  buildCertificate,
  validateCertificate,
  verifyCertificate,
  graphNodeIdForNode,
  estimateTokens,
};
