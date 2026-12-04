'use strict';

const path = require('path');
const fs = require('fs');
const { assert, test, makePocket, ROOT, writePocketFile } = require('./harness');
const eventId = require(path.join(ROOT, 'lib', 'event-id'));
const { parseLog } = require(path.join(ROOT, 'lib', 'parser'));
const writer = require(path.join(ROOT, 'lib', 'writer'));

test('event-id: append/amend/archive preserve explicit CP-EVENT identity', () => {
  const { pocketDir } = makePocket('event-id-preserve');
  const appended = writer.appendLogBlock(pocketDir, {
    gist: '稳定身份',
    user: '验证 identity',
    action: '修改 src/cache.js',
  });
  assert.strictEqual(appended.success, true);
  let parsed = parseLog(pocketDir).blocks[0];
  assert.match(parsed.eventId, /^evt_[0-9a-f]{32}$/);
  assert.strictEqual(parsed.identity, 'explicit');
  const firstId = parsed.eventId;
  const amended = writer.amendLogBlock(pocketDir, parsed.id, { decision: '保留身份' });
  assert.strictEqual(amended.success, true);
  parsed = parseLog(pocketDir).blocks.find((block) => block.id === parsed.id);
  assert.strictEqual(parsed.eventId, firstId);
  const text = fs.readFileSync(path.join(pocketDir, 'log.md'), 'utf8');
  assert.strictEqual((text.match(/--- CP-EVENT:/g) || []).length, 1);
});

test('event-id: legacy identity is deterministic and independent generated events stay distinct', () => {
  const a = eventId.deriveEventId(['same', 'legacy']);
  const b = eventId.deriveEventId(['same', 'legacy']);
  const c = eventId.generateEventId();
  const d = eventId.generateEventId();
  assert.strictEqual(a, b);
  assert.notStrictEqual(c, d);
  assert.ok(eventId.isValidEventId(a));
});

test('event-id: parser captures CP-EVENT fields and never treats it as a key/value section', () => {
  const { pocketDir } = makePocket('event-id-line');
  const id = eventId.generateEventId();
  writePocketFile(pocketDir, 'log.md', [
    '# ContextPocket · LOG',
    '',
    '## T1 · identity · [测试]',
    `--- CP-EVENT: ${id} | parent: evt_${'0'.repeat(32)} | at: 2026-12-03T20:30:00+08:00 ---`,
    '',
    '### Action',
    '- 修改 src/cache.js',
    '',
  ].join('\n'));
  const parsed = parseLog(pocketDir).blocks[0];
  assert.strictEqual(parsed.eventId, id);
  assert.strictEqual(parsed.identity, 'explicit');
  assert.strictEqual(parsed.eventAt, '2026-12-03T20:30:00+08:00');
  assert.ok(!Object.prototype.hasOwnProperty.call(parsed.sections, 'CP-EVENT'));
});

test('event-id: findDuplicateEventIds reports duplicate identity without deciding conflict', () => {
  const id = eventId.generateEventId();
  const dup = eventId.findDuplicateEventIds([
    { eventId: id, id: 1, gist: 'A' },
    { eventId: id, id: 2, gist: 'B' },
  ]);
  assert.strictEqual(dup.length, 1);
  assert.strictEqual(dup[0].eventId, id);
});
