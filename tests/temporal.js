'use strict';

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, ROOT, writePocketFile } = require('./harness');
const temporal = require(path.join(ROOT, 'lib', 'temporal'));

test('temporal: knownAt and activeAt use separate recorded and valid timelines', () => {
  const { pocketDir } = makePocket('temporal');
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG',
    '',
    '## T1 · 双时间 · [测试]',
    '--- CP-EVENT: evt_' + 'a'.repeat(32) + ' | at: 2026-12-03T09:00:00+08:00 ---',
    '--- WHEN: 2026-12-01 09:00 → 2026-12-31 18:00 ---',
    '',
    '### Action',
    '- 修改 src/cache.js',
    '',
  ].join('\n'));
  const known = temporal.knownAt(pocketDir, '2026-12-02T00:00:00+08:00');
  const active = temporal.activeAt(pocketDir, '2026-12-02T00:00:00+08:00');
  assert.strictEqual(known.length, 0);
  assert.strictEqual(active.length, 1);
  const timeline = temporal.timeline(pocketDir, { asOf: '2026-12-02T00:00:00+08:00', scope: 'pocket' });
  assert.ok(timeline.knownAt);
  assert.ok(timeline.activeAt);
});

test('temporal: legacy no explicit time is unknown rather than inferred from mtime', () => {
  const { pocketDir } = makePocket('temporal-legacy');
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG',
    '',
    '## T1 · legacy · [测试]',
    '',
    '### Action',
    '- 修改 src/a.js',
    '',
  ].join('\n'));
  fs.utimesSync(path.join(pocketDir, 'log.md'), new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
  const result = temporal.timeline(pocketDir);
  assert.strictEqual(result.items[0].recordedAt, null);
  assert.strictEqual(result.items[0].sourceKind, 'legacy-sequence');
});
