'use strict';

const path = require('path');
const { assert, test, makePocket, ROOT } = require('./harness');
const intent = require(path.join(ROOT, 'lib', 'intent'));

test('intent ledger: overlap is conflicted and close preserves history', () => {
  const { pocketDir } = makePocket('intent-conflict');
  const first = intent.openIntent(pocketDir, { claimId: 'claim-1', files: ['src/cache.js'], ttlMinutes: 30, author: 'agent-a' });
  assert.strictEqual(first.ok, true);
  const second = intent.openIntent(pocketDir, { claimId: 'claim-1', files: ['src/cache.js'], ttlMinutes: 30, author: 'agent-b' });
  assert.strictEqual(second.intent.status, 'conflicted');
  assert.strictEqual(second.conflicts.length, 1);
  const closed = intent.closeIntent(pocketDir, first.intent.intentId);
  assert.strictEqual(closed.ok, true);
  const listed = intent.listIntents(pocketDir);
  assert.strictEqual(listed.intents.length, 2);
  assert.ok(listed.intents.some((item) => item.status === 'closed'));
});

test('intent ledger: expired intent is reported, not deleted', () => {
  const { pocketDir } = makePocket('intent-expired');
  const opened = intent.openIntent(pocketDir, { files: ['src/a.js'], ttlMinutes: 1, createdAt: '2020-01-01T00:00:00Z', expiresAt: '2020-01-01T00:01:00Z' });
  const listed = intent.listIntents(pocketDir);
  assert.strictEqual(listed.intents.length, 1);
  assert.strictEqual(listed.intents[0].status, 'expired');
  assert.ok(opened.intent.intentId);
});
