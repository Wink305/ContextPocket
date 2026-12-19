'use strict';

/**
 * M0 spike 总入口：`node tests/spikes/run-all.js`
 * 顺序运行 01–06，打印汇总 JSON；任一失败则非 0 退出。
 */

const spikes = [
  ['01-legacy-compat', require('./01-legacy-compat')],
  ['02-capsule-compiler-equiv', require('./02-capsule-compiler-equiv')],
  ['03-eight-process-merge', require('./03-eight-process-merge')],
  ['04-provider-worker-abi', require('./04-provider-worker-abi')],
  ['05-v5-profile', require('./05-v5-profile')],
  ['06-workbuddy-plugin', require('./06-workbuddy-plugin')],
];

async function runAll() {
  const results = [];
  for (const [name, mod] of spikes) {
    const result = await mod.run();
    results.push(result);
  }
  return { schema: 'm0-spike-report/v1', spikes: results };
}

module.exports = { runAll };

if (require.main === module) {
  runAll().then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((error) => { console.error(error && error.stack || String(error)); process.exit(1); });
}
