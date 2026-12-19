'use strict';

/**
 * M0 spike ③ 的并发写者：只向自己的分片追加 journal-event/v1 行。
 * 用法：node shard-writer.js <shardPath> <writerId> <count> <baseSnapshotId>
 */

const fs = require('fs');
const crypto = require('crypto');
const { canonicalJson } = require('../../../shared/memory-snapshot');

const shardPath = process.argv[2];
const writerId = process.argv[3];
const count = Number(process.argv[4]);
const base = process.argv[5] || 'snap_fixture';

for (let seq = 1; seq <= count; seq++) {
  const ctx = {};
  ctx[writerId] = seq;
  const op = { kind: 'append', target: 'claim:shared-' + (seq % 3), value: writerId + ':' + seq };
  const eventId = 'evt_' + crypto.createHash('sha256')
    .update(canonicalJson({ writerId, seq, ctx, base, op }), 'utf8')
    .digest('hex')
    .slice(0, 24);
  const event = { schema: 'journal-event/v1', writerId, seq, ctx, base, op, eventId };
  fs.appendFileSync(shardPath, canonicalJson(event) + '\n', 'utf8');
}
