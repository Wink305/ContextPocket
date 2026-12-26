#!/usr/bin/env node
'use strict';

/**
 * 测试入口：node tests/run.js
 *
 * 用法：
 *   npm test                 全部
 *   node tests/run.js unit   只跑某个套件（文件名前缀匹配）
 *
 * 零依赖：断言用 node 自带 assert，临时目录用 os.tmpdir()。
 */

const path = require('path');
const { runAll, cleanup } = require('./harness');

const SUITES = ['shared.js', 'unit.js', 'pocket.js', 'context-pack.js', 'memory-ir.js', 'memory-snapshot.js', 'node-graph.js', 'canonicalization.js', 'graph-primitives.js', 'derive-blocks.js', 'graph-store.js', 'graph-store-commands.js', 'graph-merkle.js', 'graph-receipt.js', 'graph-incremental.js', 'context-contract.js', 'memory-changeset.js', 'memory-quality.js', 'context-evaluation.js', 'hooks.js', 'importer.js', 'migrate.js', 'repair.js', 'cli.js', 'help.js', 'mcp.js', 'lang.js', 'lite.js', 'event-id.js', 'projection-kernel.js', 'temporal.js', 'graph-v2.js', 'intent.js', 'merge-event-id.js', 'policy.js', 'impact.js', 'scenario-analysis.js', 'memory-diagnostics.js', 'capability.js', 'retrieval-fixtures.js', 'contracts.js', 'v5-decision.js', 'm0-spikes.js', 'query-ir.js', 'graph-retrieval.js', 'context-capsule.js', 'context-compiler.js', 'context-layout.js', 'coverage-certificate.js', 'cir-properties.js', 'context-compat.js', 'memory-bench.js', 'file-relations.js', 'distill-candidate.js', 'workspace-relations.js', 'relation-bench.js', 'workspace-retrieval.js', 'rollback.js', 'memory-lifecycle.js', 'belief.js', 'scenario-overlay.js', 'capsule-diff.js', 'task-outcome.js', 'task-state.js', 'continuity.js', 'session-capsule.js', 'session-kernel.js', 'graph-dedupe.js', 'invariant-check.js', 'cli-mcp-310.js', 'merge-properties.js', 'agent-race.js', 'agent-cap.js', 'consistency-litmus.js', 'agent-merge.js', 'conflict-node.js', 'provider-abi.js', 'symbol-extract.js', 'test-evidence.js', 'test-select.js', 'parallel-projection.js', 'lang-provider.js', 'lang-test-select.js', 'proof-packet-tamper.js', 'proof-redaction.js', 'proof-import.js', 'proof-signature.js', 'proof-payload.js', 'verify-proof-cli.js', 'ledger-bundle.js', 'workbuddy-plugin.js'];

const filter = process.argv[2];
const selected = SUITES.filter((f) => !filter || f.startsWith(filter));

if (selected.length === 0) {
  console.error('no test suite matches "' + filter + '" — available: ' + SUITES.join(', '));
  process.exit(2);
}

(async () => {
  let failed = 0;
  for (const file of selected) {
    console.log('');
    console.log('── ' + file + ' ' + '─'.repeat(Math.max(0, 58 - file.length)));
    try {
      require(path.join(__dirname, file));
    } catch (e) {
      console.log('  FAIL loading ' + file);
      console.log((e && e.stack) || String(e));
      failed++;
      continue;
    }
    failed += await runAll();
  }

  cleanup();
  console.log('');
  console.log(failed === 0 ? '  ALL TESTS PASS' : '  ' + failed + ' TEST(S) FAILED');
  process.exit(failed === 0 ? 0 : 1);
})();
