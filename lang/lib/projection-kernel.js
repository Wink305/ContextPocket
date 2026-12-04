'use strict';

const { canonicalJson, sha256, createSnapshot, digestSources } = require('./memory-snapshot');
const { compileMemoryIR } = require('./memory-ir');
const { buildNodeGraph } = require('./node-graph');

const KERNEL_VERSION = 'projection-kernel/v1';

function stableBytes(value) {
  return canonicalJson(value);
}

function project(pocketDir, options = {}) {
  const snapshot = options.snapshot || createSnapshot(pocketDir, { withNodeGraph: false });
  const ir = options.ir || snapshot.ir || compileMemoryIR(pocketDir, { graph: snapshot.legacyGraph });
  const graph = options.graph || snapshot.nodeGraph || buildNodeGraph(pocketDir, { snapshot: snapshot, ir: ir });
  const contract = options.contract || null;
  const searchIndex = options.searchIndex || null;
  const memoryDigest = snapshot.memoryDigest || digestSources(snapshot.sources || []);
  const projection = {
    kernelVersion: KERNEL_VERSION,
    projection: snapshot.projection,
    snapshotId: snapshot.snapshotId,
    memoryDigest,
  };
  const receipt = {
    kernelVersion: KERNEL_VERSION,
    snapshotId: snapshot.snapshotId,
    projectionHash: sha256(stableBytes({ ir: ir, graph: graph, contract: contract, searchIndex: searchIndex })),
  };
  return {
    snapshot,
    ir,
    graph,
    contract,
    searchIndex,
    receipt,
    stableBytes: stableBytes({ snapshot: projection, ir: ir, graph: graph, contract: contract, searchIndex: searchIndex }),
  };
}

module.exports = { KERNEL_VERSION, project, stableBytes };
