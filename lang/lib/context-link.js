'use strict';

/**
 * ContextPocket 4.0 M1 — P3 link：只基于锚点/lineage 的确定性边，不做关键词或向量相似度。
 */

const { canonicalJson } = require('./memory-snapshot');

function anchorKey(node) {
  const anchor = (node.anchors && node.anchors[0]) || {};
  return anchor.pocket + '/' + anchor.file + (anchor.block ? '#' + anchor.block : '');
}

function buildLinks(nodes) {
  const list = (nodes || []).slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byAnchor = new Map();
  for (const node of list) {
    const key = anchorKey(node);
    if (!key) continue;
    if (!byAnchor.has(key)) byAnchor.set(key, []);
    byAnchor.get(key).push(node);
  }
  const edges = [];
  const seen = new Set();
  for (const group of byAnchor.values()) {
    if (group.length < 2) continue;
    const root = group[0];
    for (let i = 1; i < group.length; i++) {
      const node = group[i];
      if (node.id === root.id) continue;
      const key = node.id + '\u0000derived-from\u0000' + root.id;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ type: 'derived-from', from: node.id, to: root.id, basis: 'same-anchor', strength: 'weak' });
    }
  }
  edges.sort((a, b) => (a.from + a.type + a.to < b.from + b.type + b.to ? -1 : 1));
  return edges;
}

function linkDigest(edges) {
  return require('crypto').createHash('sha256').update(canonicalJson(edges), 'utf8').digest('hex');
}

module.exports = { buildLinks, linkDigest, anchorKey };
