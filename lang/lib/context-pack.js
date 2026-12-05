'use strict';

const { searchAny, whyMany } = require('./query');
const { expandGraph, readGraph, searchNodeIds } = require('./links');
const { parseLogAll } = require('./parser');
const { searchSemantic } = require('./semantic-retrieval');
const { compileContract } = require('./context-contract');

const DEFAULT_MAX_ITEMS = 12;
const DEFAULT_MAX_CHARS = 6000;
const MAX_ITEMS = 100;
const MAX_CHARS = 100000;
const MAX_TOKENS = 200000;

function charLength(value) {
  return Array.from(value).length;
}

function estimateTokens(value) {
  const chunks = String(value).match(/[\u0000-\u007f]+|[^\u0000-\u007f]/gu) || [];
  let total = 0;
  for (const chunk of chunks) {
    if (/^[\u0000-\u007f]+$/.test(chunk)) {
      const parts = chunk.match(/[A-Za-z0-9_]+|[^A-Za-z0-9_\s]/g) || [];
      for (const part of parts) {
        total += /^[A-Za-z0-9_]+$/.test(part) ? Math.max(1, Math.ceil(part.length / 4)) : 1;
      }
    } else {
      total += Array.from(chunk).length;
    }
  }
  return total;
}

function boundedInteger(value, fallback, min, max, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return parsed;
}

function citationFor(hit) {
  switch (hit.type) {
    case 'T':
      return {
        ref: `T${hit.id}`,
        source: `${hit.archived ? 'log-archive.md' : 'log.md'}#T${hit.id}`,
        title: hit.gist || `T${hit.id}`,
      };
    case 'FIX':
      return {
        ref: `${hit.fixId} (corrects T${hit.targetId})`,
        source: `${hit.archived ? 'log-archive.md' : 'log.md'}#${hit.fixId}`,
        title: hit.gist || hit.fixId,
      };
    case 'ADR':
      return { ref: `ADR-${hit.adrId}`, source: `decisions.md#ADR-${hit.adrId}`, title: hit.title || `ADR-${hit.adrId}` };
    case 'R':
      return { ref: `R${hit.rId}`, source: `requirements.md#R${hit.rId}`, title: hit.text || `R${hit.rId}` };
    case 'K':
      return { ref: `K${hit.id}`, source: `knowledge.md#K${hit.id}`, title: hit.title || `K${hit.id}` };
    case 'pref':
      return { ref: 'Preference', source: 'preferences.md', title: hit.line || 'Preference' };
    default:
      return { ref: String(hit.type || 'Memory'), source: 'ContextPocket/', title: String(hit.title || hit.text || hit.type || 'Memory') };
  }
}

function excerptText(text) {
  const chars = Array.from(text);
  if (chars.length <= 500) return text;
  const suffix = ' … [excerpt truncated]';
  return chars.slice(0, 500 - Array.from(suffix).length).join('') + suffix;
}

function makeItem(hit) {
  const citation = citationFor(hit);
  const excerpts = (hit.highlights || []).slice(0, 3).map((highlight) => ({
    field: highlight.field || 'content',
    text: excerptText(highlight.text),
  }));
  const metadata = {};
  for (const key of ['status', 'confidence', 'kind', 'sources']) {
    if (hit[key] !== undefined && hit[key] !== null) metadata[key] = hit[key];
  }
  if (hit.archived) metadata.archived = true;
  return Object.assign({
    ref: citation.ref,
    source: citation.source,
    type: hit.type,
    title: citation.title,
    excerpts,
  }, metadata);
}

function renderItem(item) {
  const lines = [`- [${item.ref}] ${item.title} (${item.source})`];
  if (item.reason) lines.push(`  - why included: ${item.reason}`);
  if (Number.isFinite(item.semanticScore)) {
    lines.push(`  - semantic similarity: ${item.semanticScore.toFixed(4)} (${item.semanticProvider})`);
  }
  if (item.matchedFiles && item.matchedFiles.length > 0) {
    lines.push(`  - changed files: ${item.matchedFiles.join(', ')}`);
  }
  if (item.trust) {
    lines.push(`  - memory trust: ${item.trust.status}`);
    for (const signal of item.trust.signals) {
      lines.push(`    - ${signal.type} (${signal.certainty})${signal.source ? ` [${signal.source}]` : ''}`);
    }
  }
  for (const excerpt of item.excerpts) {
    lines.push(`  - ${excerpt.field}: ${excerpt.text}`);
  }
  if (item.status || item.confidence) {
    lines.push(`  - metadata: ${[item.status, item.confidence].filter(Boolean).join(' · ')}`);
  }
  if (item.sources && item.sources.length > 0) {
    lines.push(`  - knowledge sources: ${item.sources.join(', ')}`);
  }
  return lines.join('\n');
}

function evidenceSource(source, tId, ref) {
  const anchor = ref || (tId === null || tId === undefined ? '' : `T${tId}`);
  return `${source || 'ContextPocket/'}${anchor ? `#${anchor}` : ''}`;
}

function edgeEvidenceSource(edge) {
  const ref = edge.from.startsWith('adr:') ? edge.from.slice(4) : edge.from;
  return evidenceSource(edge.source, edge.tId, ref);
}

function assessTrust(item, hit, graph, blocksById) {
  const signals = [];
  const addSignal = (type, certainty, source) => {
    const signal = { type, certainty };
    if (source) signal.source = source;
    signals.push(signal);
  };

  if (hit.type === 'T') {
    const id = `T${hit.id}`;
    const corrections = graph.edges.filter((edge) =>
      edge.type === 'references' && edge.to === id && (edge.via === 'corrects' || edge.via === 'fix')
    );
    for (const edge of corrections) {
      addSignal('explicitly_corrected_by', 'explicit', edgeEvidenceSource(edge));
    }

    const block = blocksById.get(hit.id);
    if (block && block.sections && (block.sections.Uncertain || []).length > 0) {
      addSignal('contains_unconfirmed_items', 'explicit', item.source);
    }

    const files = new Set(graph.edges
      .filter((edge) => edge.type === 'modifies' && edge.from === id)
      .map((edge) => edge.to));
    const laterChanges = graph.edges.filter((edge) =>
      edge.type === 'modifies' &&
      files.has(edge.to) &&
      edge.from !== id &&
      /^T\d+$/.test(edge.from) &&
      Number(edge.from.slice(1)) > hit.id
    );
    const seenChanges = new Set();
    for (const edge of laterChanges) {
      if (seenChanges.has(edge.from)) continue;
      seenChanges.add(edge.from);
      addSignal('related_file_changed_later', 'suggestive', edgeEvidenceSource(edge));
    }
  } else if (hit.type === 'ADR') {
    const id = `adr:ADR-${hit.adrId}`;
    const replacements = graph.edges.filter((edge) => edge.type === 'supersedes' && edge.to === id);
    for (const edge of replacements) {
      addSignal('explicitly_superseded_by', 'explicit', edgeEvidenceSource(edge));
    }
  }

  if (hit.type === 'K') {
    if (hit.status === 'stale' || hit.status === 'superseded' || hit.status === 'draft') {
      addSignal(`knowledge_marked_${hit.status}`, 'declared', item.source);
    }
    if (hit.confidence === 'disputed') addSignal('knowledge_marked_disputed', 'declared', item.source);
  }
  if (hit.type === 'R' && hit.uncertain) {
    addSignal('requirement_marked_uncertain', 'declared', item.source);
  }

  let status = 'no_staleness_signal';
  if (signals.some((signal) => signal.type === 'explicitly_corrected_by')) {
    status = 'explicitly_corrected';
  } else if (signals.some((signal) => signal.type === 'explicitly_superseded_by')) {
    status = 'superseded';
  } else if (signals.some((signal) => signal.type === 'knowledge_marked_disputed')) {
    status = 'disputed';
  } else if (signals.some((signal) => signal.certainty !== 'suggestive')) {
    status = 'review_suggested';
  } else if (signals.some((signal) => signal.certainty === 'suggestive')) {
    status = 'review_suggested';
  }

  item.trust = { status, signals };
  return item;
}

function makeRelatedItem(node) {
  const first = node.path[0];
  const evidence = node.path.map((edge) => ({
    relation: edge.type,
    source: edge.source,
    tId: edge.tId,
    from: edge.from,
    to: edge.to,
  }));
  const source = first
    ? `${first.source}${first.tId === null ? '' : `#T${first.tId}`}`
    : 'ContextPocket/graph';
  return {
    ref: node.id,
    source,
    type: node.type,
    title: node.label || node.id,
    reason: `connected by ${node.path.map((edge) => edge.type).join(' → ')} from task-matched evidence`,
    distance: node.distance,
    evidence,
    excerpts: [],
  };
}

function hitKey(hit) {
  if (hit.type === 'T') return `T:${hit.id}`;
  if (hit.type === 'FIX') return `FIX:${hit.fixId}`;
  if (hit.type === 'ADR') return `ADR:${hit.adrId}`;
  if (hit.type === 'R') return `R:${hit.rId}`;
  if (hit.type === 'K') return `K:${hit.id}`;
  return `${hit.type}:${hit.line || hit.title || ''}`;
}

function fuseSearchResults(lexical, semantic, limit) {
  const fused = new Map();
  (lexical.results || []).forEach((hit, index) => {
    const key = hitKey(hit);
    const row = fused.get(key) || { hit: Object.assign({}, hit), score: 0 };
    row.lexicalRank = index + 1;
    row.score += 1 / (60 + index + 1);
    fused.set(key, row);
  });
  (semantic && semantic.results || []).forEach((hit, index) => {
    const key = hitKey(hit);
    const row = fused.get(key) || { hit: Object.assign({}, hit), score: 0 };
    row.semanticRank = index + 1;
    row.hit.semanticScore = hit.semanticScore;
    row.hit.semanticProvider = semantic.provider;
    row.score += 1 / (60 + index + 1);
    fused.set(key, row);
  });

  const rows = [...fused.values()].sort((a, b) =>
    b.score - a.score || hitKey(a.hit).localeCompare(hitKey(b.hit))
  );
  return {
    results: rows.slice(0, limit).map((row) => Object.assign(row.hit, {
      lexicalRank: row.lexicalRank || null,
      semanticRank: row.semanticRank || null,
    })),
    total: rows.length,
    fused: rows.length,
  };
}

/**
 * Compile a bounded, read-only context pack from search evidence.
 * The hard budget is measured in Unicode code points; optional token limits use
 * a provider-neutral estimate and are explicitly not an exact tokenizer count.
 */
function buildContextPack(pocketDir, task, options = {}) {
  const query = typeof task === 'string' ? task.trim() : '';
  if (!query) throw new Error('task is required');

  const maxItems = boundedInteger(options.maxItems, DEFAULT_MAX_ITEMS, 1, MAX_ITEMS, 'maxItems');
  const maxChars = boundedInteger(options.maxChars, DEFAULT_MAX_CHARS, 256, MAX_CHARS, 'maxChars');
  const maxTokens = boundedInteger(options.maxTokens, null, 64, MAX_TOKENS, 'maxTokens');
  const changedFiles = [...new Set((options.changedFiles || [])
    .filter((file) => typeof file === 'string' && file.trim())
    .map((file) => file.trim().replace(/\\/g, '/')))].slice(0, 100);
  const header = `# Context pack\nTask: ${query}\nWorking tree: ${changedFiles.length} changed file(s) considered\n\n`;
  if (charLength(header) > maxChars) {
    throw new Error(`task is too long for the ${maxChars}-character context budget`);
  }
  if (maxTokens !== null && estimateTokens(header) > maxTokens) {
    throw new Error(`task header exceeds the estimated ${maxTokens}-token context budget`);
  }

  const semantic = options.semantic === true
    ? searchSemantic(pocketDir, query, options.semanticProvider, {
      minSimilarity: options.minSimilarity,
      useIndex: options.useIndex !== false,
    })
    : null;
  const lexical = searchAny(pocketDir, query, {
    limit: semantic ? 0 : maxItems,
    rank: 'bm25',
    useIndex: options.useIndex !== false,
  });
  const search = semantic
    ? fuseSearchResults(lexical, semantic, maxItems)
    : lexical;
  const trustEnabled = options.trust === true;
  let relatedCandidates = [];
  let expansion = null;
  let graph = null;
  if (trustEnabled || (options.expand !== undefined && options.expand !== null && options.expand !== false)) {
    // 调用方可以传入已派生的图：契约模式必须零写入，而 readGraph 会在缓存过期时重建。
    graph = options.graph || readGraph(pocketDir).graph;
  }
  // 调用方可以传入已解析的 log 块：快照路径已经解析过一次，不必再来一遍。
  const blocksById = trustEnabled
    ? new Map((options.blocks || parseLogAll(pocketDir).blocks).map((block) => [block.id, block]))
    : null;
  const directCandidates = search.results.map((hit) => {
    const reason = hit.lexicalRank && hit.semanticRank
      ? 'matched task terms and semantic similarity (reciprocal-rank fusion)'
      : hit.semanticRank
        ? `matched semantic similarity via ${semantic.provider}`
        : 'matched task terms (BM25)';
    const item = Object.assign(makeItem(hit), {
      reason,
      matchedBy: 'task',
      semanticScore: hit.semanticScore,
      semanticProvider: hit.semanticProvider,
      lexicalRank: hit.lexicalRank,
      semanticRank: hit.semanticRank,
    });
    return trustEnabled ? assessTrust(item, hit, graph, blocksById) : item;
  });
  const directKeys = new Set(directCandidates.map(hitKey));
  const changedCandidates = [];
  const changedFilesByHit = new Map();
  const fileMatches = whyMany(pocketDir, changedFiles, { limit: maxItems });
  for (const file of changedFiles) {
    const keyFile = file.toLowerCase().replace(/\\/g, '/');
    for (const match of fileMatches.get(keyFile) || []) {
      const key = `T:${match.id}`;
      if (!changedFilesByHit.has(key)) changedFilesByHit.set(key, []);
      changedFilesByHit.get(key).push(file);
      if (directKeys.has(key) || changedCandidates.some((candidate) => hitKey(candidate.hit) === key)) continue;
      const hit = {
        type: 'T',
        id: match.id,
        gist: match.gist,
        tags: match.tags,
        archived: match.archived,
        highlights: match.references.map((reference) => ({
          field: reference.section,
          text: reference.text,
        })),
      };
      changedCandidates.push({
        hit,
        item: Object.assign(makeItem(hit), {
          reason: `historical evidence for changed file ${file} (${match.evidence})`,
          matchedBy: 'changed_file',
          matchedFiles: [file],
        }),
      });
      if (changedCandidates.length >= maxItems) break;
    }
    if (changedCandidates.length >= maxItems) break;
  }
  for (const item of directCandidates) {
    const files = changedFilesByHit.get(hitKey(item));
    if (files && files.length > 0) item.matchedFiles = [...new Set(files)];
  }
  const fileItems = changedCandidates.map((candidate) =>
    trustEnabled ? assessTrust(candidate.item, candidate.hit, graph, blocksById) : candidate.item
  );
  if (options.expand !== undefined && options.expand !== null && options.expand !== false) {
    const depth = boundedInteger(options.expand, 1, 1, 3, 'expand');
    const seedIds = searchNodeIds(search.results.concat(changedCandidates.map((candidate) => candidate.hit)));
    if (seedIds.length > 0) {
      expansion = expandGraph(graph, seedIds, depth, {
        exclude: seedIds,
        rank: true,
        maxNodes: 100,
      });
      relatedCandidates = expansion.results.map(makeRelatedItem);
    }
  }
  const candidates = directCandidates.concat(fileItems, relatedCandidates);
  const selected = [];
  const blocks = [];
  const footerFor = (directOmitted, fileOmitted, relatedOmitted, hasMoreGraph) => {
    const parts = [];
    if (directOmitted > 0) parts.push(`${directOmitted} matching item(s)`);
    if (fileOmitted > 0) parts.push(`${fileOmitted} changed-file history item(s)`);
    if (relatedOmitted > 0) parts.push(`${relatedOmitted} graph neighbor(s)`);
    if (hasMoreGraph) parts.push('additional graph nodes omitted by the safety limit');
    return parts.length > 0 ? `\n\n[Omitted: ${parts.join('; ')}]` : '';
  };
  const noMatches = 'No matching evidence found.';
  const totalCandidates = directCandidates.length + fileItems.length + relatedCandidates.length;
  const minimumTail = totalCandidates > 0
    ? footerFor(search.total, changedCandidates.length, relatedCandidates.length, !!(expansion && expansion.hasMore))
    : noMatches;
  if (charLength(header + minimumTail) > maxChars ||
      (maxTokens !== null && estimateTokens(header + minimumTail) > maxTokens)) {
    throw new Error(`task is too long for the ${maxChars}-character context budget`);
  }

  for (const item of candidates) {
    const block = renderItem(item);
    const nextSelected = selected.concat(item);
    const nextBlocks = blocks.concat(block);
    const nextTask = nextSelected.filter((candidate) => candidate.matchedBy === 'task').length;
    const nextFiles = nextSelected.filter((candidate) => candidate.matchedBy === 'changed_file').length;
    const nextRelated = nextSelected.filter((candidate) => candidate.distance !== undefined).length;
    const directOmitted = Math.max(0, search.total - nextTask);
    const fileOmitted = Math.max(0, changedCandidates.length - nextFiles);
    const relatedOmitted = Math.max(0, relatedCandidates.length - nextRelated);
    const footer = footerFor(directOmitted, fileOmitted, relatedOmitted, !!(expansion && expansion.hasMore));
    const text = header + nextBlocks.join('\n\n') + footer;
    if (charLength(text) <= maxChars && (maxTokens === null || estimateTokens(text) <= maxTokens)) {
      selected.push(item);
      blocks.push(block);
    }
  }

  const includedDirect = selected.filter((item) => item.matchedBy === 'task').length;
  const includedChanged = selected.filter((item) => item.matchedBy === 'changed_file').length;
  const includedRelated = selected.filter((item) => item.distance !== undefined).length;
  const omittedDirect = Math.max(0, search.total - includedDirect);
  const omittedChanged = Math.max(0, changedCandidates.length - includedChanged);
  const omittedRelated = Math.max(0, relatedCandidates.length - includedRelated);
  const omitted = omittedDirect + omittedChanged + omittedRelated;
  let text = header + blocks.join('\n\n');
  if (selected.length === 0 && totalCandidates === 0) {
    text += noMatches;
  } else {
    text += footerFor(omittedDirect, omittedChanged, omittedRelated, !!(expansion && expansion.hasMore));
  }

  let audit = null;
  if (options.audit === true) {
    const renderAuditText = (items) => {
      const taskCount = items.filter((item) => item.matchedBy === 'task').length;
      const fileCount = items.filter((item) => item.matchedBy === 'changed_file').length;
      const relatedCount = items.filter((item) => item.distance !== undefined).length;
      const tail = totalCandidates === 0
        ? noMatches
        : footerFor(
          Math.max(0, search.total - taskCount),
          Math.max(0, changedCandidates.length - fileCount),
          Math.max(0, relatedCandidates.length - relatedCount),
          !!(expansion && expansion.hasMore)
        );
      return header + items.map(renderItem).join('\n\n') + (items.length > 0 ? tail : tail);
    };
    const selectedSet = new Set(selected);
    const excluded = candidates.filter((item) => !selectedSet.has(item));
    const itemAudit = (item) => ({
      ref: item.ref,
      source: item.source,
      type: item.type,
      matchedBy: item.matchedBy || 'graph',
      rationale: item.reason || 'related graph evidence',
      characters: charLength(renderItem(item)),
      estimatedTokens: estimateTokens(renderItem(item)),
    });
    audit = {
      included: selected.map(itemAudit),
      excluded: excluded.map((item) => Object.assign(itemAudit(item), { reason: 'budget_limit' })),
      retrievalOmitted: semantic
        ? Math.max(0, search.total - search.results.length)
        : Math.max(0, search.total - search.results.length),
      retrieval: semantic ? {
        mode: 'hybrid',
        provider: semantic.provider,
        lexicalCandidates: lexical.total,
        semanticCandidates: semantic.total,
        semanticCorpusDocuments: semantic.corpusDocuments,
        fusedCandidates: search.fused,
        fusion: 'reciprocal-rank fusion (k=60)',
        semanticCache: {
          reusedDocuments: semantic.cache.reused,
          embeddedDocuments: semantic.cache.embedded,
        },
      } : {
        mode: 'bm25',
        lexicalCandidates: search.total,
        semanticCandidates: 0,
        fusedCandidates: search.total,
      },
      sourceCoverage: [...new Set(selected.map((item) => item.source))],
      typeCoverage: [...new Set(selected.map((item) => item.type))],
      counterfactuals: selected.map((item) => {
        const without = selected.filter((candidate) => candidate !== item);
        const currentCounterfactual = renderAuditText(without);
        const nextCandidate = excluded.find((candidate) => {
          const candidateText = renderAuditText(without.concat(candidate));
          return charLength(candidateText) <= maxChars &&
            (maxTokens === null || estimateTokens(candidateText) <= maxTokens);
        });
        return {
          removedRef: item.ref,
          freedCharacters: Math.max(0, charLength(text) - charLength(currentCounterfactual)),
          freedEstimatedTokens: Math.max(0, estimateTokens(text) - estimateTokens(currentCounterfactual)),
          nextFittingCandidate: nextCandidate ? {
            ref: nextCandidate.ref,
            source: nextCandidate.source,
            rationale: nextCandidate.reason || 'related graph evidence',
          } : null,
        };
      }),
    };
  }

  return {
    task: query,
    ranking: semantic ? 'bm25+semantic-rrf' : 'bm25',
    budget: {
      unit: 'Unicode code points',
      max: maxChars,
      used: charLength(text),
      estimatedTokens: estimateTokens(text),
      maxTokens,
      tokenEstimate: maxTokens === null ? null : 'provider-neutral heuristic, not an exact model tokenizer',
    },
    totalMatches: search.total,
    retrieval: semantic ? {
      mode: 'hybrid',
      provider: semantic.provider,
      lexicalCandidates: lexical.total,
      semanticCandidates: semantic.total,
      semanticCorpusDocuments: semantic.corpusDocuments,
      fusedCandidates: search.fused,
      fusion: 'reciprocal-rank fusion (k=60)',
      semanticCache: {
        reusedDocuments: semantic.cache.reused,
        embeddedDocuments: semantic.cache.embedded,
      },
    } : {
      mode: 'bm25',
      lexicalCandidates: search.total,
      semanticCandidates: 0,
      fusedCandidates: search.total,
    },
    included: includedDirect,
    changedFileItems: includedChanged,
    relatedIncluded: includedRelated,
    workingTree: options.workingTree || null,
    omitted,
    audit,
    items: selected.filter((item) => item.distance === undefined),
    related: selected.filter((item) => item.distance !== undefined),
    graph: expansion ? { depth: expansion.depth, hasMore: expansion.hasMore } : null,
    text,
  };
}

/**
 * 契约模式的唯一入口：默认 pack 一行不改，只有显式 --contract 才走这里。
 *
 * 背景车道复用 buildContextPack —— 契约不该有第二套检索逻辑，
 * 否则"硬约束优先"与"背景相关"会各自漂移。
 *
 * @param {string} pocketDir
 * @param {string} task
 * @param {object} [options] 透传给 compileContract
 */
function buildContract(pocketDir, task, options = {}) {
  // 只有"没指定"才补默认提供者：显式传 null 表示这条请求不要背景检索
  // （preflight 不带任务时就是这样），不能被 || 覆盖回默认。
  const provider = options.backgroundProvider === undefined
    ? ((dir, query, opts) => buildContextPack(dir, query, {
      maxItems: opts.maxItems,
      maxChars: opts.maxChars,
      changedFiles: opts.changedFiles,
      workingTree: opts.workingTree,
      graph: opts.graph,
      useIndex: false,
    }))
    : options.backgroundProvider;
  return compileContract(pocketDir, task, Object.assign({}, options, { backgroundProvider: provider }));
}

module.exports = {
  buildContextPack,
  buildContract,
  estimateTokens,
  DEFAULT_MAX_ITEMS,
  DEFAULT_MAX_CHARS,
};
