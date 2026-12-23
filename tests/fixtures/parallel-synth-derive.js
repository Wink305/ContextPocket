'use strict';

/**
 * parallel-projection 测试专用合成 deriveShard（仅测试夹具，生产代码不引用）。
 * 每个输出节点的内容只取决于输入 key（与分片号/分片数无关），用于在真实 worker_threads 中
 * 低成本验证 1k/10k 节点规模在 k=1,2,4,8 下归并字节一致。
 */

const crypto = require('crypto');

function sha(text) {
  return 'sha256:' + crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function deriveShard(payload) {
  const sources = payload.sources || {};
  const prov = payload.provenance || { providerId: 'synth.test', version: '1.0.0', digest: sha('prov') };
  const nodes = [];
  const edges = [];
  for (const key of Object.keys(sources).sort()) {
    if (key === '__conflict_trigger__') continue;
    const id = 'symbol:' + key;
    nodes.push({
      id,
      type: 'Symbol',
      label: key,
      scope: 'file:' + (key.split('/')[0] || 'root'),
      status: 'declared',
      evidenceStrength: 'weak',
      contentHash: sha(key + ':v1'),
      provenance: { providerId: prov.providerId, providerVersion: prov.version, digest: prov.digest, file: key },
    });
    if (sources[key] && sources[key].parent) {
      edges.push({ from: id, to: 'symbol:' + sources[key].parent, type: 'depends-on', evidenceStrength: 'weak', provenance: { providerId: prov.providerId, digest: prov.digest } });
    }
  }
  return { nodes, edges, warnings: [], pendingImports: [], exportsByFile: {}, symbolsByFile: {} };
}

module.exports = { deriveShard };
