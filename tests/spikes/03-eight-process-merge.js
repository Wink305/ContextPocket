'use strict';

/**
 * M0 spike ③：8 进程并发写各自分片 + 集合纯函数 merge 原型。
 *
 * 原型范围：分片级并发追加 → 读取全部分片 → eventId 重算与去重 → 冲突检测 →
 * 确定性排序与字节摘要 → 乱序重放字节一致 → 重复合并幂等。完整因果/拓扑/pending 留给 M3。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const { canonicalJson } = require(path.join(ROOT, 'shared', 'memory-snapshot'));
const WRITER = path.join(__dirname, 'fixtures', 'shard-writer.js');
const WRITERS = 8;
const EVENTS_PER_WRITER = 25;

function eventIdOf(event) {
  return 'evt_' + crypto.createHash('sha256')
    .update(canonicalJson({
      writerId: event.writerId,
      seq: event.seq,
      ctx: event.ctx,
      base: event.base,
      op: event.op,
    }), 'utf8')
    .digest('hex')
    .slice(0, 24);
}

function mergeShardTexts(texts) {
  const byId = new Map();
  const conflicts = [];
  let parsed = 0;
  let duplicates = 0;
  for (const text of texts) {
    for (const line of String(text).split('\n')) {
      if (!line.trim()) continue;
      parsed++;
      const event = JSON.parse(line);
      const expected = eventIdOf(event);
      if (event.eventId !== expected) conflicts.push({ kind: 'bad-event-id', eventId: event.eventId });
      if (byId.has(event.eventId)) {
        if (canonicalJson(byId.get(event.eventId)) !== canonicalJson(event)) {
          conflicts.push({ kind: 'event-id-conflict', eventId: event.eventId });
        } else {
          duplicates++;
        }
        continue;
      }
      byId.set(event.eventId, event);
    }
  }
  const events = Array.from(byId.values()).sort((a, b) => a.eventId < b.eventId ? -1 : a.eventId > b.eventId ? 1 : 0);
  const bytes = Buffer.from(canonicalJson(events), 'utf8');
  const digest = 'sha256:' + crypto.createHash('sha256').update(bytes).digest('hex');
  const counts = {
    parsed,
    unique: events.length,
    applied: events.length,
    changeset: 0,
    conflict: conflicts.length,
    reject: 0,
    pending: 0,
    duplicates,
  };
  return { events, bytes, digest, conflicts, counts };
}

function spawnWriter(shardPath, writerId, base) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WRITER, shardPath, writerId, String(EVENTS_PER_WRITER), base], {
      cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('shard writer ' + writerId + ' exited ' + code + ': ' + stderr));
    });
  });
}

async function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-spike03-'));
  try {
    const shardDir = path.join(dir, 'inbox', 'agents');
    fs.mkdirSync(shardDir, { recursive: true });
    const base = 'snap_fixture';
    const writerIds = Array.from({ length: WRITERS }, (_, i) => 'ag_' + String(i + 1).padStart(12, '0'));
    const shardPaths = writerIds.map((id) => path.join(shardDir, id + '.md'));

    await Promise.all(writerIds.map((id, i) => spawnWriter(shardPaths[i], id, base)));

    const texts = shardPaths.map((p) => fs.readFileSync(p, 'utf8'));
    const expectedLines = WRITERS * EVENTS_PER_WRITER;
    for (const text of texts) {
      assert.strictEqual(text.trim().split('\n').length, EVENTS_PER_WRITER, 'each shard must hold its own events');
    }

    const merged = mergeShardTexts(texts);
    assert.strictEqual(merged.counts.parsed, expectedLines);
    assert.strictEqual(merged.counts.unique, expectedLines, '0 lost events');
    assert.strictEqual(merged.conflicts.length, 0, 'no conflicts for clean concurrent append');
    assert.strictEqual(merged.counts.applied + merged.counts.changeset + merged.counts.conflict
      + merged.counts.reject + merged.counts.pending, merged.counts.unique, 'conservation must hold');

    // 乱序重放：分片顺序与分片内行顺序都反转，字节必须一致。
    const shuffledTexts = texts.slice().reverse().map((text) => {
      const lines = text.trim().split('\n');
      return lines.reverse().join('\n') + '\n';
    });
    const replayed = mergeShardTexts(shuffledTexts);
    assert.ok(replayed.bytes.equals(merged.bytes), 'shuffled replay must be byte-identical');
    assert.strictEqual(replayed.digest, merged.digest);

    // 重复合并幂等：同一批事件再来一遍（整份复制），结果不变。
    const duplicated = mergeShardTexts(texts.concat(texts));
    assert.ok(duplicated.bytes.equals(merged.bytes), 'duplicate merge must be idempotent');
    assert.strictEqual(duplicated.counts.duplicates, expectedLines);
    assert.strictEqual(duplicated.counts.unique, expectedLines);

    // 同 eventId 异内容必须显式报冲突，不静默选边。
    const tamperedLine = fs.readFileSync(shardPaths[0], 'utf8').trim().split('\n')[0];
    const tampered = JSON.parse(tamperedLine);
    tampered.op.value = 'tampered';
    const conflictMerge = mergeShardTexts(texts.concat([canonicalJson(tampered) + '\n']));
    const kinds = conflictMerge.conflicts.map((entry) => entry.kind);
    assert.ok(kinds.indexOf('event-id-conflict') !== -1, 'same eventId with different content must conflict');
    assert.ok(kinds.indexOf('bad-event-id') !== -1, 'recomputed eventId mismatch must also be reported');

    // 每个写者的 (writerId, seq) 都在合并结果里。
    const seen = new Set(merged.events.map((event) => event.writerId + ':' + event.seq));
    for (const id of writerIds) {
      for (let seq = 1; seq <= EVENTS_PER_WRITER; seq++) {
        assert.ok(seen.has(id + ':' + seq), 'lost event ' + id + ':' + seq);
      }
    }

    return {
      name: '03-eight-process-merge',
      ok: true,
      writers: WRITERS,
      eventsPerWriter: EVENTS_PER_WRITER,
      totalEvents: expectedLines,
      digest: merged.digest,
      counts: merged.counts,
      checks: {
        zeroLost: true,
        shuffledReplayByteIdentical: true,
        duplicateMergeIdempotent: true,
        eventIdConflictDetected: true,
        conservation: true,
      },
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { run };

if (require.main === module) {
  run().then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error) => { console.error(error && error.stack || String(error)); process.exit(1); });
}
