'use strict';

/**
 * 4.0 M0：把六个 spike 纳入主套件，保证可复跑（spike 代码只放在 tests/spikes/，不进生产路径）。
 */

const path = require('path');
const { assert, test } = require('./harness');
const { runAll } = require(path.join(__dirname, 'spikes', 'run-all'));

test('m0 spikes: all six M0 spikes pass and report their evidence', async () => {
  const report = await runAll();
  assert.strictEqual(report.spikes.length, 6);
  const names = report.spikes.map((item) => item.name);
  assert.deepStrictEqual(names, [
    '01-legacy-compat',
    '02-capsule-compiler-equiv',
    '03-eight-process-merge',
    '04-provider-worker-abi',
    '05-v5-profile',
    '06-workbuddy-plugin',
  ]);
  for (const spike of report.spikes) {
    assert.strictEqual(spike.ok, true, spike.name + ' failed');
  }
});
