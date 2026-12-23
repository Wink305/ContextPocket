'use strict';

/**
 * cp.symbols 参考 provider（入口 ≤100 行）。
 *
 * 纯函数：只消费宿主物化好的冻结 sources，不碰 fs / 时钟 / 随机源；
 * 抽取逻辑复用 symbol-extract（lib 优先，回退 shared），强度恒 weak。
 */

let extractor;
try {
  extractor = require('../../lib/symbol-extract.js');
} catch (e) {
  extractor = require('../../shared/symbol-extract.js');
}

function runProvider(snapshot, sources, manifest) {
  const provenance = {
    providerId: manifest.id,
    providerVersion: manifest.version,
    digest: manifest.digest || '',
  };
  const out = extractor.extractSymbolGraph(sources || {}, provenance);
  return { nodes: out.nodes, edges: out.edges, warnings: out.warnings };
}

module.exports = { runProvider };
