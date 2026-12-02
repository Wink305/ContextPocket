'use strict';

const path = require('path');
const crypto = require('crypto');
const { ensureFreshIndex, collectDocs, docFields, formatDocHit } = require('./indexer');

const MAX_SEMANTIC_DOCS = 5000;
const EMBED_BATCH_SIZE = 64;
const MAX_VECTOR_DIMENSIONS = 8192;
const providerCaches = new Map();

function validateProvider(provider) {
  if (!provider || typeof provider !== 'object' ||
      typeof provider.id !== 'string' || !provider.id.trim() ||
      provider.localOnly !== true || typeof provider.embed !== 'function') {
    throw new Error('Semantic provider must export { id, localOnly: true, embed(texts) }');
  }
  return provider;
}

function loadConfiguredSemanticProvider() {
  const providerPath = process.env.CONTEXTPOCKET_SEMANTIC_PROVIDER;
  if (!providerPath) {
    throw new Error('Semantic retrieval is enabled but CONTEXTPOCKET_SEMANTIC_PROVIDER is not configured');
  }
  if (!path.isAbsolute(providerPath)) {
    throw new Error('CONTEXTPOCKET_SEMANTIC_PROVIDER path must be absolute');
  }
  let provider;
  try {
    provider = require(providerPath);
  } catch (error) {
    throw new Error(`Unable to load configured semantic provider: ${error.message}`);
  }
  return validateProvider(provider && provider.default ? provider.default : provider);
}

function normalizeVector(vector, label) {
  if (!Array.isArray(vector) || vector.length === 0 || vector.length > MAX_VECTOR_DIMENSIONS) {
    throw new Error(`${label} must be a non-empty vector with at most ${MAX_VECTOR_DIMENSIONS} dimensions`);
  }
  const normalized = vector.map(Number);
  if (normalized.some((value) => !Number.isFinite(value))) {
    throw new Error(`${label} contains a non-finite value`);
  }
  return normalized;
}

function embed(provider, texts) {
  const vectors = provider.embed(texts);
  if (vectors && typeof vectors.then === 'function') {
    throw new Error('Semantic provider embed(texts) must be synchronous');
  }
  if (!Array.isArray(vectors) || vectors.length !== texts.length) {
    throw new Error(`Semantic provider returned ${Array.isArray(vectors) ? vectors.length : 'an invalid number of'} vectors for ${texts.length} text(s)`);
  }
  const normalized = vectors.map((vector, index) => normalizeVector(vector, `Semantic vector ${index + 1}`));
  const dimension = normalized[0] && normalized[0].length;
  if (normalized.some((vector) => vector.length !== dimension)) {
    throw new Error('Semantic provider returned vectors with inconsistent dimensions');
  }
  return normalized;
}

function documentText(doc) {
  return docFields(doc)
    .map(([text]) => String(text || '').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 12000);
}

function documentHash(doc) {
  return crypto.createHash('sha256').update(documentText(doc), 'utf8').digest('hex');
}

function cosineSimilarity(left, right) {
  if (left.length !== right.length) throw new Error('Semantic provider changed vector dimensions');
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index++) {
    dot += left[index] * right[index];
    leftNorm += left[index] * left[index];
    rightNorm += right[index] * right[index];
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

function cacheFor(pocketDir, provider, entries) {
  const cacheKey = path.resolve(pocketDir) + '\0' + provider.id;
  let cache = providerCaches.get(cacheKey);
  if (!cache) {
    cache = new Map();
    providerCaches.set(cacheKey, cache);
  }

  const active = new Set(entries.map(([key]) => key));
  for (const key of cache.keys()) {
    if (!active.has(key)) cache.delete(key);
  }

  const missing = entries.filter(([key, , hash]) => !cache.has(key) || cache.get(key).hash !== hash);
  for (let offset = 0; offset < missing.length; offset += EMBED_BATCH_SIZE) {
    const batch = missing.slice(offset, offset + EMBED_BATCH_SIZE);
    const vectors = embed(provider, batch.map(([, doc]) => documentText(doc)));
    batch.forEach(([key, , hash], index) => cache.set(key, { hash, vector: vectors[index] }));
  }
  return { cache, reused: entries.length - missing.length, embedded: missing.length };
}

/**
 * Search all indexed memory documents using a caller-configured local embedder.
 * The core keeps vectors in process memory only; providers may maintain their own
 * cache, but the Pocket never silently persists potentially sensitive embeddings.
 */
function searchSemantic(pocketDir, query, providerInput, options = {}) {
  const provider = validateProvider(providerInput || loadConfiguredSemanticProvider());
  const indexedDocs = options.useIndex === false
    ? collectDocs(pocketDir).docs
    : (ensureFreshIndex(pocketDir) || {}).docs;
  if (!indexedDocs) throw new Error('Semantic retrieval could not read or build the Pocket search index');
  const docs = indexedDocs instanceof Map ? indexedDocs : new Map(Object.entries(indexedDocs));
  const entries = [...docs.entries()].map(([key, doc]) => [key, doc, documentHash(doc)]);
  if (entries.length > MAX_SEMANTIC_DOCS) {
    throw new Error(`Semantic retrieval is limited to ${MAX_SEMANTIC_DOCS} memory documents per Pocket; use lexical search or reduce archived memory first`);
  }

  const boundedQuery = String(query || '').trim();
  if (!boundedQuery) throw new Error('Semantic query is required');
  const queryVector = embed(provider, [boundedQuery])[0];
  const cached = cacheFor(pocketDir, provider, entries);
  const threshold = options.minSimilarity === undefined ? 0 : Number(options.minSimilarity);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new Error('minSimilarity must be a number from 0 to 1');
  }

  const rows = [];
  for (const [key, doc] of entries) {
    const score = cosineSimilarity(queryVector, cached.cache.get(key).vector);
    if (score <= 0 || score < threshold) continue;
    const text = documentText(doc);
    const hit = formatDocHit(doc, [{ field: 'semantic', text: text.slice(0, 500) }], 1);
    rows.push(Object.assign(hit, { semanticScore: score, semanticKey: key }));
  }
  rows.sort((a, b) => b.semanticScore - a.semanticScore || a.semanticKey.localeCompare(b.semanticKey));

  return {
    results: rows,
    total: rows.length,
    provider: provider.id,
    corpusDocuments: entries.length,
    cache: cached,
  };
}

module.exports = {
  MAX_SEMANTIC_DOCS,
  searchSemantic,
  loadConfiguredSemanticProvider,
  cosineSimilarity,
};
