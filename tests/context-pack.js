'use strict';

const path = require('path');
const fs = require('fs');
const { execFileSync } = require('child_process');
const { assert, test, makePocket, makeLinkedPocket, writePocketFile, readPocketFile, ROOT } = require('./harness');
const { buildContextPack } = require(path.join(ROOT, 'lib', 'context-pack'));
const { listChangedFiles, listDiffFiles } = require(path.join(ROOT, 'lib', 'working-tree'));
const writer = require(path.join(ROOT, 'lib', 'writer'));

test('context pack: emits bounded, ranked excerpts with stable source citations', () => {
  const { pocketDir } = makePocket('context-pack');
  writer.appendLogBlock(pocketDir, {
    gist: 'Token refresh concurrency',
    tags: ['auth'],
    user: ['Fix token refresh concurrency safely'],
    action: ['Updated src/auth.js — serialized token refresh requests for concurrency'],
    conflictCheck: false,
  });
  writer.appendLogBlock(pocketDir, {
    gist: 'Unrelated UI polish',
    tags: ['ui'],
    user: ['Improve the settings layout'],
    action: ['Updated src/settings.js — aligned controls'],
    conflictCheck: false,
  });

  const pack = buildContextPack(pocketDir, 'token refresh concurrency', { useIndex: false });
  assert.strictEqual(pack.ranking, 'bm25');
  assert.ok(pack.items.length > 0, 'matching evidence should be included');
  assert.strictEqual(pack.items[0].ref, 'T1');
  assert.strictEqual(pack.items[0].source, 'log.md#T1');
  assert.ok(pack.text.includes('Token refresh concurrency'));
  assert.strictEqual(pack.budget.used, Array.from(pack.text).length);
  assert.ok(pack.budget.used <= pack.budget.max, 'rendered pack must stay within its character budget');
});

test('context pack: reports omitted matches and rejects invalid inputs', () => {
  const { pocketDir } = makeLinkedPocket('context-pack-budget');
  const log = readPocketFile(pocketDir, 'log.md');
  writePocketFile(pocketDir, 'log.md', log.replace('窗口应为闭区间', '闭区间 ' + 'extra detail '.repeat(60)));

  const pack = buildContextPack(pocketDir, '闭区间', { maxItems: 2, maxChars: 256, useIndex: false });
  assert.ok(pack.omitted > 0, 'budget truncation must be visible');
  assert.ok(pack.text.includes('Omitted'));
  assert.ok(pack.budget.used <= pack.budget.max);
  assert.throws(() => buildContextPack(pocketDir, '   '), /task is required/);
  assert.throws(() => buildContextPack(pocketDir, 'alpha', { maxChars: 100 }), /maxChars/);
});

test('context pack audit: exposes evidence coverage and leave-one-out budget effects without changing pack text', () => {
  const { pocketDir } = makeLinkedPocket('context-pack-audit');
  const plain = buildContextPack(pocketDir, '初版索引', { useIndex: false });
  const audited = buildContextPack(pocketDir, '初版索引', { useIndex: false, audit: true });

  assert.strictEqual(audited.text, plain.text);
  assert.ok(audited.audit.included.some((item) => item.ref === 'T1'));
  assert.ok(audited.audit.sourceCoverage.includes('log.md#T1'));
  assert.ok(audited.audit.typeCoverage.includes('T'));
  assert.ok(audited.audit.counterfactuals.some((item) => item.removedRef === 'T1'));
});

test('context pack: graph expansion includes related nodes with source-backed reasons', () => {
  const { pocketDir } = makeLinkedPocket('context-pack-graph');
  const pack = buildContextPack(pocketDir, '初版索引', { expand: 1, useIndex: false });

  assert.ok(pack.items.some((item) => item.ref === 'T1'));
  const file = pack.related.find((item) => item.ref === 'file:src/a.ts');
  assert.ok(file, JSON.stringify(pack.related));
  assert.strictEqual(file.source, 'log.md#T1');
  assert.ok(file.reason.includes('modifies'));
  assert.ok(file.evidence.every((edge) => edge.source && edge.tId !== null));
  assert.strictEqual(pack.graph.depth, 1);
  assert.ok(pack.budget.used <= pack.budget.max);
});

test('context pack: trust signals distinguish explicit corrections from possible staleness', () => {
  const { pocketDir } = makeLinkedPocket('context-pack-trust');
  const pack = buildContextPack(pocketDir, '初版索引', { trust: true, useIndex: false });
  const oldTurn = pack.items.find((item) => item.ref === 'T1');

  assert.strictEqual(oldTurn.trust.status, 'explicitly_corrected');
  assert.ok(oldTurn.trust.signals.some((signal) =>
    signal.type === 'explicitly_corrected_by' && signal.certainty === 'explicit' && signal.source === 'log.md#T2'
  ));
  assert.ok(oldTurn.trust.signals.some((signal) =>
    signal.type === 'related_file_changed_later' && signal.certainty === 'suggestive'
  ));
  assert.ok(pack.text.includes('memory trust: explicitly_corrected'));

  const adrPack = buildContextPack(pocketDir, '用倒排索引', { trust: true, useIndex: false });
  const oldDecision = adrPack.items.find((item) => item.ref === 'ADR-1');
  assert.ok(oldDecision, JSON.stringify(adrPack.items));
  assert.strictEqual(oldDecision.trust.status, 'superseded');
  assert.ok(oldDecision.trust.signals.some((signal) =>
    signal.type === 'explicitly_superseded_by' && signal.source === 'decisions.md#ADR-2'
  ));
});

test('context pack: changed files seed historical evidence and token estimates are hard-capped', () => {
  const { pocketDir } = makeLinkedPocket('context-pack-working-tree');
  const pack = buildContextPack(pocketDir, 'no task words match this history', {
    changedFiles: ['src/a.ts'],
    workingTree: { status: 'available', files: ['src/a.ts'] },
    maxTokens: 128,
    useIndex: false,
  });

  assert.ok(pack.changedFileItems > 0);
  assert.ok(pack.items.some((item) =>
    item.matchedBy === 'changed_file' &&
    item.matchedFiles.includes('src/a.ts') &&
    item.source.startsWith('log.md#T')
  ));
  assert.strictEqual(pack.workingTree.status, 'available');
  assert.ok(pack.budget.estimatedTokens <= pack.budget.maxTokens);
  assert.match(pack.budget.tokenEstimate, /not an exact model tokenizer/);
  assert.ok(pack.text.includes('historical evidence for changed file src/a.ts'));
  assert.throws(() => buildContextPack(pocketDir, 'task', { maxTokens: 63 }), /maxTokens/);
});

test('context pack: Git working-tree detection is read-only and excludes Pocket internals', () => {
  const { projectDir, pocketDir } = makePocket('context-pack-git-status');
  execFileSync('git', ['-c', 'core.autocrlf=false', 'init', '-q'], { cwd: projectDir });
  fs.writeFileSync(path.join(projectDir, 'tracked.js'), 'before\n', 'utf8');
  execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '-A'], { cwd: projectDir });
  execFileSync('git', ['-c', 'user.name=ContextPocket Test', '-c', 'user.email=test@example.invalid',
    'commit', '-q', '-m', 'fixture'], { cwd: projectDir });
  fs.writeFileSync(path.join(projectDir, 'tracked.js'), 'after\n', 'utf8');
  fs.writeFileSync(path.join(projectDir, 'untracked.js'), 'new\n', 'utf8');
  fs.writeFileSync(path.join(pocketDir, 'review-only.md'), 'not a code change\n', 'utf8');

  const result = listChangedFiles(projectDir);
  assert.strictEqual(result.status, 'available');
  assert.deepStrictEqual(result.files, ['tracked.js', 'untracked.js']);
  execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '-A'], { cwd: projectDir });
  execFileSync('git', ['-c', 'user.name=ContextPocket Test', '-c', 'user.email=test@example.invalid',
    'commit', '-q', '-m', 'changed files'], { cwd: projectDir });
  const diff = listDiffFiles(projectDir, 'HEAD~1');
  assert.strictEqual(diff.status, 'available');
  assert.deepStrictEqual(diff.files, ['tracked.js', 'untracked.js']);
  assert.throws(() => listDiffFiles(projectDir, '--output=unsafe'), /non-empty branch/);
});

test('context pack: optional local semantic retrieval finds paraphrases and keeps BM25 as fallback', () => {
  const { pocketDir } = makePocket('context-pack-semantic');
  writer.appendLogBlock(pocketDir, {
    gist: 'Nebula credential rotation',
    tags: ['security'],
    user: ['Rotate credentials without interrupting active sessions'],
    action: ['Updated src/nebula-auth.js — kept existing sessions valid during credential rotation'],
    conflictCheck: false,
  });
  let embedCalls = 0;
  const provider = {
    id: 'test-local-v1',
    localOnly: true,
    embed(texts) {
      embedCalls++;
      return texts.map((text) => /quartz semaphore/i.test(text)
        ? [1, 0]
        : /nebula credential/i.test(text)
          ? [0.98, 0.2]
          : [0, 1]);
    },
  };

  const lexical = buildContextPack(pocketDir, 'quartz semaphore', { useIndex: false });
  const semantic = buildContextPack(pocketDir, 'quartz semaphore', {
    semantic: true,
    semanticProvider: provider,
    useIndex: false,
    audit: true,
  });

  assert.strictEqual(lexical.totalMatches, 0, 'BM25-only remains unchanged and cannot match the paraphrase');
  assert.strictEqual(semantic.ranking, 'bm25+semantic-rrf');
  assert.strictEqual(semantic.retrieval.provider, provider.id);
  assert.strictEqual(semantic.retrieval.lexicalCandidates, 0);
  assert.strictEqual(semantic.retrieval.semanticCandidates, 1);
  assert.strictEqual(semantic.items[0].ref, 'T1');
  assert.ok(semantic.items[0].source.startsWith('log.md#T'));
  assert.ok(semantic.items[0].reason.includes('semantic similarity'));
  assert.ok(semantic.text.includes('semantic similarity:'));
  assert.strictEqual(semantic.audit.retrieval.mode, 'hybrid');
  assert.ok(semantic.budget.used <= semantic.budget.max);

  const cached = buildContextPack(pocketDir, 'quartz semaphore', {
    semantic: true,
    semanticProvider: provider,
    useIndex: false,
  });
  assert.strictEqual(cached.retrieval.semanticCache.reusedDocuments, cached.retrieval.semanticCorpusDocuments);
  assert.strictEqual(cached.retrieval.semanticCache.embeddedDocuments, 0);
  assert.strictEqual(embedCalls, 3, 'second query reuses document vectors and only embeds the query again');
});
