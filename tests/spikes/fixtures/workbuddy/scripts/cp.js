'use strict';

/**
 * WorkBuddy 插件薄包装（M0 骨架）：把插件调用转发到仓库 bin/context-pocket.js。
 * 真实路径解析与错误处理在 M6 打包时按 WorkBuddy 插件变量重写。
 */

const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const cli = path.join(repoRoot, 'bin', 'context-pocket.js');
const result = spawnSync(process.execPath, [cli].concat(process.argv.slice(2)), {
  stdio: 'inherit',
  env: process.env,
});
process.exit(result.status === null ? 1 : result.status);
