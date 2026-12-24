'use strict';

/**
 * ContextPocket 4.0 M5 — Exchange Fabric 证明包（proof-packet/v1，experimental）
 *
 * 组装可携带的最小充分子图证明包：交付子图根 graphRoot、逐节点包含证明、脱敏
 * 排除证明、可选 Frame/Session/Coverage/Receipt payload、Ed25519 域分离签名。
 *
 * 签名输入：UTF8("ctxproof\0proof-packet/v1\0") || canonicalBytes(unsignedPacket)。
 * proof-packet/v1 在 4.0.x 稳定门之前恒标 experimental。
 *
 * 契约：docs/contracts/proof-packet.v1.md、docs/PLAN-4.0.md §3.6 / §5 / §6.4
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  canonicalBytes, V5_PROFILE, projectNode, projectEdge,
  buildLeaves, merkleRoot, inclusionProof, exclusionProof, compareNodeId, compareByCodePoint,
} = require('./graph-primitives');
const { canonicalJson, sha256: sha256OfText } = require('./memory-snapshot');
const merkle = require('./merkle');
const actorLib = require('./actor');
const sessionCapsule = require('./session-capsule');
const { SELECTION_POLICY, selectSubgraph } = require('./proof-select');

const PACKET_VERSION = 'proof-packet/v1';
const PACKET_STATUS = 'experimental';
const PACKET_SCHEMA_LABEL = 'proof-packet/v1';
const SIGNING_DOMAIN = 'ctxproof\u0000proof-packet/v1\u0000';
const GRAPH_PROOF_SCHEMA = 'graph-proof/v1';
const PROOF_CANONICALIZATION = V5_PROFILE.canonicalization;
const PROOF_GRAPH_SCHEMA = V5_PROFILE.graphSchema;
const WORKSPACE_SCHEMA = 'workspace-graph/v6';
const REDACT_REASONS = ['pii', 'secret', 'third-party', 'policy'];

const PACKET_FIELDS = [
  'packetVersion', 'graphSchema', 'workspaceSchema', 'canonicalization', 'graphRoot', 'leafCount',
  'sourceGraphRoot', 'sourceLeafCount', 'createdAt', 'issuer', 'scope', 'selection', 'externalRefs',
  'nodes', 'edges', 'proofs', 'redactions', 'frames', 'sessions', 'attestations', 'signature',
];
const NODE_FIELDS = [
  'id', 'type', 'contentHash', 'source', 'recordedAt', 'occurredAt', 'validFrom', 'validTo',
  'scope', 'status', 'evidenceStrength', 'provenance', 'legacyId', 'label',
];
const EDGE_FIELDS = [
  'from', 'to', 'type', 'source', 'evidenceStrength', 'scope', 'recordedAt', 'occurredAt',
  'span', 'basis', 'validFrom', 'validTo', 'provenance',
];
const HASH_RE = /^sha256:[0-9a-f]{64}$/;

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

/** 二进制规范字节摘要（与契约 bytesDigestOf 一致）。 */
function bytesDigest(value) {
  return 'sha256:' + sha256Hex(canonicalBytes(value));
}

function unsignedOf(packet) {
  const copy = JSON.parse(JSON.stringify(packet));
  delete copy.signature;
  return copy;
}

function signingInput(packet) {
  return Buffer.concat([Buffer.from(SIGNING_DOMAIN, 'utf8'), canonicalBytes(unsignedOf(packet))]);
}

function serializePacket(packet) {
  return canonicalJson(packet) + '\n';
}

function canonicalPacketBytes(packet) {
  return Buffer.from(serializePacket(packet), 'utf8');
}

function packetIdOf(packet) {
  return 'pkt_' + sha256Hex(canonicalPacketBytes(packet)).slice(0, 24);
}

function pickFields(source, fields) {
  const out = {};
  for (const key of fields) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

function normalizeNode(node) {
  const raw = pickFields(node || {}, NODE_FIELDS);
  raw.label = raw.label === null || raw.label === undefined ? '' : String(raw.label);
  const projected = projectNode(raw, V5_PROFILE);
  if (!HASH_RE.test(projected.contentHash)) projected.contentHash = sha256Digest(canonicalBytes(projected));
  return projected;
}

function sha256Digest(buffer) {
  return 'sha256:' + sha256Hex(buffer);
}

function normalizeEdges(edges) {
  const byKey = new Map();
  for (const edge of edges || []) {
    const raw = pickFields(edge || {}, EDGE_FIELDS);
    raw.source = raw.source === null || raw.source === undefined ? '' : String(raw.source);
    const projected = projectEdge(raw, V5_PROFILE);
    const key = projected.from + '\u0000' + projected.to + '\u0000' + projected.type;
    if (!byKey.has(key)) byKey.set(key, projected);
  }
  return Array.from(byKey.values()).sort((a, b) =>
    compareByCodePoint(a.from, b.from) || compareByCodePoint(a.to, b.to) || compareByCodePoint(a.type, b.type));
}

function normalizeNodes(nodes) {
  const byId = new Map();
  for (const node of nodes || []) {
    const normalized = normalizeNode(node);
    if (!byId.has(normalized.id)) byId.set(normalized.id, normalized);
  }
  return Array.from(byId.values()).sort((a, b) => compareNodeId(a.id, b.id));
}

function normalizeExternalRefs(refs) {
  const byId = new Map();
  for (const ref of refs || []) {
    if (!ref || typeof ref.id !== 'string' || !ref.id) continue;
    byId.set(ref.id, {
      id: ref.id,
      kind: typeof ref.kind === 'string' && ref.kind ? ref.kind : 'node',
      reason: typeof ref.reason === 'string' && ref.reason ? ref.reason : 'external reference',
    });
  }
  return Array.from(byId.values()).sort((a, b) => compareNodeId(a.id, b.id));
}

function signPacket(packet, privateKey) {
  const key = actorLib.privateKeyObject(privateKey);
  const publicKey = actorLib.publicKeyOf(key);
  const keyId = actorLib.keyIdOfPublicKey(publicKey);
  const unsignedForSig = unsignedOf(packet);
  const input = Buffer.concat([Buffer.from(SIGNING_DOMAIN, 'utf8'), canonicalBytes(unsignedForSig)]);
  const sig = crypto.sign(null, input, key).toString('base64url');
  return Object.assign({}, unsignedForSig, { signature: { alg: 'Ed25519', keyId, publicKey, sig } });
}

function proofArtifactBase(kind, nodeId, root, leafCount) {
  return {
    schema: GRAPH_PROOF_SCHEMA,
    canonicalization: PROOF_CANONICALIZATION,
    graphSchema: PROOF_GRAPH_SCHEMA,
    kind,
    nodeId,
    root,
    leafCount,
  };
}

function inclusionArtifacts(nodes, edges) {
  const leaves = buildLeaves(nodes, edges, V5_PROFILE);
  const root = merkleRoot(leaves.map((leaf) => leaf.hash));
  const byId = new Map(leaves.map((leaf) => [leaf.id, leaf]));
  const proofs = nodes.map((node) => {
    const p = inclusionProof(leaves, node.id);
    return Object.assign(proofArtifactBase('inclusion', node.id, root, leaves.length), {
      index: p.index, leafHash: p.leafHash, siblings: p.siblings,
    });
  });
  return { leaves, root, leafCount: leaves.length, byId, proofs: proofs.map((artifact) => ({ kind: 'inclusion', nodeId: artifact.nodeId, artifact })) };
}

function exclusionArtifact(leaves, root, nodeId) {
  const ex = exclusionProof(leaves, nodeId);
  return Object.assign(proofArtifactBase('exclusion', nodeId, root, leaves.length), {
    predecessor: ex.predecessor,
    successor: ex.successor,
  });
}

/** 文本中是否引用了指定 id（带边界检查，避免 event:T1 误中 event:T12）。 */
function mentionsId(text, id) {
  let index = text.indexOf(id);
  const isWord = (ch) => !!ch && /[A-Za-z0-9]/.test(ch);
  while (index !== -1) {
    const before = index === 0 ? '' : text[index - 1];
    const after = text[index + id.length] || '';
    if (!isWord(before) && !isWord(after)) return true;
    index = text.indexOf(id, index + 1);
  }
  return false;
}

function bodyMentionsRemoved(text, removedNodes) {
  for (const node of removedNodes) {
    if (node.contentHash && text.indexOf(node.contentHash) !== -1) return true;
    if (mentionsId(text, node.id)) return true;
  }
  return false;
}

/**
 * 脱敏：删 R → 污点闭包（provenance/label 引用被删 contentHash 或 id 的节点连带删除）→
 * 重投影重算交付根 → 为全部被删节点生成对交付根的非包含证明；帧/会话/回执污点升级单独报告。
 */
function redactSubgraph(selectedNodes, selectedEdges, redactionInputs, defaultReason, payloads, sourceById) {
  const inputs = redactionInputs || [];
  const reasonById = new Map();
  for (const item of inputs) {
    const entry = typeof item === 'string' ? { nodeId: item, reason: defaultReason || 'policy' } : item;
    if (!entry || typeof entry.nodeId !== 'string' || !entry.nodeId) return { ok: false, code: 'BAD_REDACTION', reason: 'redaction needs nodeId' };
    const reason = entry.reason || defaultReason || 'policy';
    if (REDACT_REASONS.indexOf(reason) === -1) return { ok: false, code: 'BAD_REDACTION', reason: 'invalid redaction reason: ' + reason };
    reasonById.set(entry.nodeId, reason);
  }

  const selectedIds = new Set(selectedNodes.map((node) => node.id));
  const removedSet = new Set(reasonById.keys());
  const taintPool = new Map(selectedNodes.map((node) => [node.id, node]));
  for (const id of reasonById.keys()) {
    const sourceNode = sourceById && sourceById.get(id);
    if (sourceNode) taintPool.set(id, sourceNode);
  }

  for (let round = 0; round <= selectedNodes.length; round++) {
    const removedNodes = Array.from(taintPool.values()).filter((node) => removedSet.has(node.id));
    let changed = false;
    for (const node of selectedNodes) {
      if (removedSet.has(node.id)) continue;
      const provText = JSON.stringify(node.provenance === undefined ? null : node.provenance);
      const contentHit = removedNodes.some((r) => node.contentHash === r.contentHash || (r.contentHash && provText.indexOf(r.contentHash) !== -1));
      const idHit = removedNodes.some((r) => mentionsId(provText, r.id));
      if (contentHit || idHit) {
        removedSet.add(node.id);
        changed = true;
      }
    }
    if (!changed) break;
  }

  for (const id of removedSet) if (!reasonById.has(id)) reasonById.set(id, 'policy');
  const removedNodes = Array.from(taintPool.values()).filter((node) => removedSet.has(node.id));
  const explicitIds = new Set(inputs.map((r) => (typeof r === 'string' ? r : r.nodeId)));

  const nodes = selectedNodes.filter((node) => !removedSet.has(node.id));
  const edges = normalizeEdges(selectedEdges).filter((edge) => !removedSet.has(edge.from) && !removedSet.has(edge.to));
  const { leaves, root, leafCount, proofs } = inclusionArtifacts(nodes, edges);
  const redactions = Array.from(reasonById.keys()).sort(compareNodeId).map((nodeId) => ({
    nodeId,
    reason: reasonById.get(nodeId),
    exclusionProof: exclusionArtifact(leaves, root, nodeId),
  }));

  const droppedFrames = [];
  const keptFrames = [];
  for (const frame of payloads.frames) {
    if (bodyMentionsRemoved(JSON.stringify(frame.body), removedNodes)) droppedFrames.push(frame.frameId);
    else keptFrames.push(frame);
  }
  const droppedSessionTaskIds = [];
  const keptSessions = [];
  for (const session of payloads.sessions) {
    if (bodyMentionsRemoved(JSON.stringify(session.body), removedNodes)) droppedSessionTaskIds.push(session.taskId);
    else keptSessions.push(session);
  }
  let droppedCoverage = false;
  let coverage = payloads.coverage;
  if (coverage) {
    const covText = JSON.stringify(coverage);
    if (droppedFrames.indexOf(coverage.frameId) !== -1 || bodyMentionsRemoved(covText, removedNodes)) {
      coverage = null;
      droppedCoverage = true;
    }
  }
  let droppedReceipts = 0;
  const receipts = [];
  for (const receipt of payloads.receipts) {
    const proofsInReceipt = receipt && Array.isArray(receipt.proofs) ? receipt.proofs : [];
    if (proofsInReceipt.some((p) => p && removedSet.has(p.nodeId))) droppedReceipts++;
    else receipts.push(receipt);
  }

  return {
    ok: true,
    nodes,
    edges,
    root,
    leafCount,
    leaves,
    proofs,
    redactions,
    payloads: { frames: keptFrames, sessions: keptSessions, coverage, receipts },
    report: {
      requestedIds: Array.from(explicitIds).sort(compareNodeId),
      removedNodes: removedNodes.map((node) => node.id).sort(compareNodeId),
      removedEdges: selectedEdges.length - edges.length,
      taintedCascadeIds: Array.from(removedSet).filter((id) => !explicitIds.has(id)).sort(compareNodeId),
      droppedFrames,
      frameTaintEscalated: droppedFrames.length > 0,
      droppedSessionTaskIds,
      droppedCoverage,
      droppedReceipts,
    },
  };
}

function normalizeFrameInput(item) {
  const body = item.frame || item.body || item;
  const frameId = item.frameId || (body && body.frameId);
  if (typeof frameId !== 'string' || !frameId) throw packetError('BAD_FRAME', 'frame payload missing frameId');
  return {
    wrapper: { frameId, schema: 'context-frame/v1', body, digest: bytesDigest(body) },
    certificate: item.certificate || null,
  };
}

function normalizeSessionInput(item) {
  const body = item.capsule || item.body || item;
  const taskId = item.taskId || (body && body.taskId);
  if (typeof taskId !== 'string' || !taskId) throw packetError('BAD_SESSION', 'session payload missing taskId');
  return { taskId, schema: 'session-capsule/v1', body, digest: bytesDigest(body) };
}

function packetError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function sortById(list, key) {
  return list.slice().sort((a, b) => compareNodeId(a[key], b[key]));
}

function readJsonOrMarkdown(file, kind) {
  const text = fs.readFileSync(file, 'utf8');
  if (kind === 'session' && /\.md$/i.test(file)) return sessionCapsule.parseSessionCapsule(text);
  const parsed = JSON.parse(text);
  if (kind === 'frame' && parsed && parsed.frame) return parsed;
  if (kind === 'session' && parsed && parsed.capsule) return parsed.capsule;
  return parsed;
}

/** 解析 CLI/MCP 传入的 frame/session/coverage/receipt 文件路径或口袋内 id。 */
function loadPayloadFiles(pocketDir, options = {}) {
  const frames = (options.frames || []).slice();
  const certificates = options.coverage ? [options.coverage] : [];
  for (const spec of options.frameFiles || []) {
    const value = String(spec);
    let file = value;
    if (!fs.existsSync(file)) {
      const candidate = path.join(pocketDir, '.contextpocket', 'frames', value.replace(/\.json$/, '') + '.json');
      if (fs.existsSync(candidate)) file = candidate;
      else throw packetError('FRAME_NOT_FOUND', 'frame artifact not found: ' + value);
    }
    const raw = readJsonOrMarkdown(file, 'frame');
    frames.push(raw.frame ? { frame: raw.frame, certificate: raw.certificate || null } : raw);
    if (raw.certificate) certificates.push(raw.certificate);
  }
  const sessions = (options.sessions || []).slice();
  for (const spec of options.sessionFiles || []) {
    const value = String(spec);
    let file = value;
    if (!fs.existsSync(file)) {
      const candidate = path.join(pocketDir, '.contextpocket', 'sessions', value + '.ctxsession.md');
      if (fs.existsSync(candidate)) file = candidate;
      else throw packetError('SESSION_NOT_FOUND', 'session capsule not found: ' + value);
    }
    sessions.push(readJsonOrMarkdown(file, 'session'));
  }
  const receipts = (options.receipts || []).slice();
  for (const file of options.receiptFiles || []) receipts.push(readJsonOrMarkdown(String(file), 'receipt'));
  return { frames, sessions, coverage: certificates[0] || null, receipts };
}

/**
 * 组装 proof-packet/v1（纯内存输入 graph: {nodes, edges}）。
 * 默认不签名（unsigned）；sign:true + privateKey（或 actorId+keysDir 本地密钥）时签名。
 */
function buildProofPacket(options = {}) {
  try {
    if (!options.graph || !Array.isArray(options.graph.nodes)) return { ok: false, code: 'GRAPH_REQUIRED', reason: 'options.graph.nodes required' };
    const sourceNodes = normalizeNodes(options.graph.nodes);
    const sourceEdges = normalizeEdges(options.graph.edges || []);
    const sel = selectSubgraph({ nodes: sourceNodes, edges: sourceEdges }, {
      roots: options.roots || options.root || options.claim,
      maxHops: options.maxHops,
      budget: options.budget,
      pinnedIds: options.pinnedIds,
      queryDigest: options.queryDigest,
      minimize: options.minimize,
      verdict: options.verdict,
    });
    if (!sel.ok) return sel;

    const byId = new Map(sourceNodes.map((node) => [node.id, node]));
    const selectedNodes = sel.nodeIds.map((id) => byId.get(id));
    const loaded = options.loadPayload ? loadPayloadFiles(options.pocketDir || '.', options) : options;
    const frames = (loaded.frames || []).map(normalizeFrameInput);
    const sessions = (loaded.sessions || []).map(normalizeSessionInput).sort((a, b) => compareNodeId(a.taskId, b.taskId));
    const payloads = {
      frames: frames.map((f) => f.wrapper).sort((a, b) => compareNodeId(a.frameId, b.frameId)),
      sessions,
      coverage: loaded.coverage || frames.map((f) => f.certificate).find(Boolean) || null,
      receipts: (loaded.receipts || []).slice().sort((a, b) => compareByCodePoint(JSON.stringify(a), JSON.stringify(b))),
    };

    const bySourceId = new Map(sourceNodes.map((node) => [node.id, node]));
    const redacted = redactSubgraph(selectedNodes, sel.edges, options.redactions || options.redact || [], options.redactReason || 'policy', payloads, bySourceId);
    if (!redacted.ok) return redacted;

    const sourceRootInfo = merkle.graphRootOf({ nodes: sourceNodes, edges: sourceEdges });
    const hideSource = options.hideSourceRoot === true || options.sourceGraphRoot === null;
    const scopePockets = options.scopePockets || options.pockets || ['default'];
    const asOf = options.asOf === undefined ? null : options.asOf;
    const trustDomains = options.trustDomains || ['td:local'];
    const workspace = options.workspace || ('ws_' + sha256OfText('workspace:' + String(options.workspaceSeed || scopePockets.join(','))).slice(0, 16));
    const actorId = options.actorId || (options.issuer && options.issuer.actorId) || 'human_' + sha256OfText('local-owner').slice(0, 8);

    const unsigned = {
      packetVersion: PACKET_VERSION,
      graphSchema: PROOF_GRAPH_SCHEMA,
      workspaceSchema: WORKSPACE_SCHEMA,
      canonicalization: PROOF_CANONICALIZATION,
      graphRoot: redacted.root,
      leafCount: redacted.leafCount,
      sourceGraphRoot: hideSource ? null : (options.sourceGraphRoot || sourceRootInfo.root),
      sourceLeafCount: hideSource ? null : (options.sourceLeafCount === undefined ? sourceRootInfo.leafCount : options.sourceLeafCount),
      createdAt: options.createdAt || new Date().toISOString(),
      issuer: options.issuer || {
        actorId,
        displayName: options.displayName || 'ContextPocket Issuer',
        workspace,
        pockets: (options.issuerPockets || scopePockets).slice(),
      },
      scope: {
        pockets: scopePockets.slice(),
        asOf,
        includeDerived: options.includeDerived === true,
        trustDomains: trustDomains.slice(),
      },
      selection: {
        policy: SELECTION_POLICY,
        roots: sel.record.roots.slice(),
        queryDigest: sel.record.queryDigest,
        maxHops: sel.record.maxHops,
        budget: { maxNodes: sel.record.budget.maxNodes, maxEdges: sel.record.budget.maxEdges },
        trimmed: sel.record.trimmed.map((t) => ({ nodeId: t.nodeId, reason: t.reason })),
      },
      externalRefs: normalizeExternalRefs(options.externalRefs),
      nodes: redacted.nodes,
      edges: redacted.edges,
      proofs: redacted.proofs,
      redactions: redacted.redactions,
      frames: redacted.payloads.frames,
      sessions: redacted.payloads.sessions,
      attestations: { coverage: redacted.payloads.coverage, receipts: redacted.payloads.receipts },
    };

    let packet = unsigned;
    if (options.sign === true && options.noSign !== true) {
      const privateKey = options.privateKey || actorLib.loadOrCreateKey(actorId, { keysDir: options.keysDir }).privateKey;
      packet = signPacket(unsigned, privateKey);
    }

    // 导出即 canary 扫描：被删节点 contentHash + 显式 canary 串任一命中即拒绝导出（fail closed）。
    const text = serializePacket(packet);
    const scanTargets = (options.canaries || []).concat(redacted.redactions.map((r) => {
      const sourceNode = bySourceId.get(r.nodeId);
      return sourceNode ? sourceNode.contentHash : null;
    }).filter(Boolean));
    const leaks = scanForLeaks(text, scanTargets);
    if (leaks.length > 0) return { ok: false, code: 'CANARY_LEAK', reason: 'canary/removed hash leaked into packet: ' + leaks.length + ' hit(s)' };

    return {
      ok: true,
      status: PACKET_STATUS,
      packet,
      packetId: packetIdOf(packet),
      text,
      markdown: renderProofMarkdown(packet),
      selection: sel.record,
      redactionReport: redacted.report,
      sourceGraph: sourceRootInfo,
    };
  } catch (error) {
    return { ok: false, code: error.code || 'PACKET_BUILD_FAILED', reason: error.message };
  }
}

function scanForLeaks(textOrBytes, needles) {
  const text = Buffer.isBuffer(textOrBytes) ? textOrBytes.toString('utf8') : String(textOrBytes);
  const hits = [];
  for (const needle of needles || []) {
    if (typeof needle === 'string' && needle.length > 0 && text.indexOf(needle) !== -1) hits.push(needle);
  }
  return hits;
}

function renderProofMarkdown(packet) {
  const header = [
    '---',
    'schema: ' + PACKET_VERSION,
    'status: ' + PACKET_STATUS,
    'graphRoot: ' + packet.graphRoot,
    '---',
    '# Context Proof Packet (experimental)',
    '',
    '```json',
  ].join('\n');
  return header + '\n' + canonicalJson(packet) + '\n```\n';
}

function parsePacketText(text) {
  const trimmed = String(text).trim();
  if (!trimmed) throw packetError('BAD_PACKET_FILE', 'empty packet input');
  try {
    if (trimmed[0] === '{') return JSON.parse(trimmed);
    const match = /```json\s*\n([\s\S]*?)\n```/.exec(trimmed);
    if (match) return JSON.parse(match[1]);
  } catch (error) {
    throw packetError('BAD_PACKET_JSON', error.message);
  }
  throw packetError('BAD_PACKET_FILE', 'expected .ctxproof JSON or .ctxproof.md with a json fence');
}

function readPacketFile(file) {
  return parsePacketText(fs.readFileSync(file, 'utf8'));
}

/** 解析 --key / --pin：文件路径（.pub / PEM / JSON）、ed25519:<16hex> 或 base64url 公钥。 */
function parseKeyPin(value) {
  if (!value) return null;
  if (typeof value === 'object' && value.publicKey && Buffer.isBuffer(value.publicKey)) {
    const b64 = value.publicKey.toString('base64url');
    return { publicKey: b64, keyId: actorLib.keyIdOfPublicKey(b64) };
  }
  let text = typeof value === 'object' ? value.publicKey || '' : String(value).trim();
  if (typeof value === 'object' && value.keyId && !value.publicKey) return { keyId: value.keyId };
  if (fs.existsSync(text) && fs.statSync(text).isFile()) {
    const content = fs.readFileSync(text, 'utf8').trim();
    if (content.indexOf('-----BEGIN') !== -1) {
      const pub = crypto.createPublicKey(content).export({ format: 'der', type: 'spki' });
      const b64 = pub.subarray(pub.length - 32).toString('base64url');
      return { publicKey: b64, keyId: actorLib.keyIdOfPublicKey(b64) };
    }
    if (content[0] === '{') return parseKeyPin(JSON.parse(content));
    text = content;
  }
  if (/^ed25519:[0-9a-f]{16}$/.test(text)) return { keyId: text };
  if (/^[0-9a-f]{64}$/.test(text)) {
    const b64 = Buffer.from(text, 'hex').toString('base64url');
    return { publicKey: b64, keyId: actorLib.keyIdOfPublicKey(b64) };
  }
  const b64 = text.replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  if (/^[A-Za-z0-9_-]{43}$/.test(b64)) return { publicKey: b64, keyId: actorLib.keyIdOfPublicKey(b64) };
  throw packetError('BAD_KEY', 'cannot parse pinned public key: ' + text.slice(0, 32));
}

/** 从私钥文件（或 keysDir + actorId）解析签名私钥。 */
function resolveSigningKey(options = {}) {
  if (options.privateKey) return options.privateKey;
  const file = options.keyFile || options.signingKeyFile;
  if (file) return actorLib.readKeyFile(file).privateKey;
  return null;
}

module.exports = {
  PACKET_VERSION,
  PACKET_STATUS,
  PACKET_SCHEMA_LABEL,
  SIGNING_DOMAIN,
  PACKET_FIELDS,
  REDACT_REASONS,
  bytesDigest,
  signingInput,
  unsignedOf,
  serializePacket,
  canonicalPacketBytes,
  packetIdOf,
  normalizeNode,
  normalizeEdges,
  signPacket,
  buildProofPacket,
  scanForLeaks,
  renderProofMarkdown,
  parsePacketText,
  readPacketFile,
  parseKeyPin,
  resolveSigningKey,
  loadPayloadFiles,
};
