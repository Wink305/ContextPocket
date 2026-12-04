'use strict';

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, ROOT } = require('./harness');
const kernel = require(path.join(ROOT, 'lib', 'projection-kernel'));

test('projection kernel: same snapshot rebuilds byte-identical IR, graph and receipt', () => {
  const { pocketDir } = makePocket('projection-kernel');
  const first = kernel.project(pocketDir);
  const assets = path.join(pocketDir, 'assets');
  if (fs.existsSync(assets)) {
    for (const name of fs.readdirSync(assets)) fs.unlinkSync(path.join(assets, name));
    fs.rmdirSync(assets);
  }
  const second = kernel.project(pocketDir);
  assert.strictEqual(first.stableBytes, second.stableBytes);
  assert.strictEqual(first.receipt.snapshotId, second.receipt.snapshotId);
  assert.strictEqual(first.receipt.projectionHash, second.receipt.projectionHash);
  assert.strictEqual(first.receipt.kernelVersion, 'projection-kernel/v1');
});
