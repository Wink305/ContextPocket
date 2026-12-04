'use strict';

const crypto = require('crypto');
const { parseLogAll } = require('./parser');

function isoDate(value) {
  if (typeof value !== 'string') return null;
  let candidate = value;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(candidate)) {
    candidate = candidate.replace(' ', 'T') + ':00';
  }
  if (!/^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.test(candidate)) return null;
  const d = new Date(candidate);
  return isNaN(d.getTime()) ? null : d;
}

function recordedAt(block) {
  if (block && block.eventAt) return block.eventAt;
  if (block && block.when && typeof block.when === 'object') {
    if (block.when.start) return block.when.start;
  }
  return null;
}

function validRange(block) {
  if (!block || !block.when) return { validFrom: null, validTo: null };
  if (block.when.kind === 'range') {
    return { validFrom: block.when.from || null, validTo: block.when.to || null };
  }
  if (block.when.kind === 'day') {
    return { validFrom: block.when.date || null, validTo: null };
  }
  return { validFrom: null, validTo: null };
}

function asDate(value) {
  if (!value) return null;
  const d = isoDate(value);
  return d;
}

function knownAt(pocketDir, asOf) {
  const data = parseLogAll(pocketDir);
  const cutoff = asDate(asOf);
  return (data.blocks || []).filter((block) => {
    const at = asDate(recordedAt(block));
    return cutoff && at ? at.getTime() <= cutoff.getTime() : false;
  }).map((block) => ({ eventId: block.eventId, identity: block.identity, recordedAt: recordedAt(block), source: 'log.md' }));
}

function activeAt(pocketDir, asOf) {
  const cutoff = asDate(asOf);
  if (!cutoff) return [];
  const data = parseLogAll(pocketDir);
  return (data.blocks || []).filter((block) => {
    const range = validRange(block);
    const from = asDate(range.validFrom);
    const to = asDate(range.validTo);
    if (!from) return false;
    if (cutoff.getTime() < from.getTime()) return false;
    if (to && cutoff.getTime() > to.getTime()) return false;
    return true;
  }).map((block) => Object.assign({ eventId: block.eventId, identity: block.identity }, validRange(block)));
}

function timeline(pocketDir, options = {}) {
  const scope = options.scope || 'pocket';
  const data = parseLogAll(pocketDir);
  const items = (data.blocks || []).map((block) => {
    const range = validRange(block);
    const at = recordedAt(block);
    return {
      eventId: block.eventId,
      identity: block.identity,
      recordedAt: at,
      validFrom: range.validFrom,
      validTo: range.validTo,
      sourceKind: block.identity === 'explicit' ? 'cp-event' : (at ? 'when' : 'legacy-sequence'),
      scope,
      tId: block.id,
    };
  }).sort((a, b) => String(a.recordedAt || '').localeCompare(String(b.recordedAt || '')) || a.tId - b.tId);
  if (options.asOf) {
    const cutoff = asDate(options.asOf);
    if (cutoff) {
      return {
        scope,
        asOf: options.asOf,
        knownAt: items.filter((item) => item.recordedAt && asDate(item.recordedAt) && asDate(item.recordedAt).getTime() <= cutoff.getTime()),
        activeAt: activeAt(pocketDir, options.asOf),
        unknownTime: items.filter((item) => !item.recordedAt && item.identity === 'legacy-derived'),
      };
    }
  }
  return { scope, asOf: options.asOf || null, items };
}

module.exports = { isoDate, recordedAt, validRange, knownAt, activeAt, timeline };
