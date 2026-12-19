'use strict';

/**
 * 4.0 M0 spike ⑤：node-graph/v5 与 canonicalization/v3 的冻结 profile 原型。
 *
 * 这里只做 M0 的决策验证，不改主线：
 *   - v4/v2 的枚举表就是现行 shared/graph-primitives.js 里的表；
 *   - v5/v3 的枚举表在 v4 基础上追加 Conflict / conflicts-with / open,resolved,dismissed / unknown；
 *   - 值编码（NFC、键按 UTF-16 码元序、禁浮点、显式 null）完全复用 graph-primitives.canonicalBytes；
 *   - 旧回执按 (graphSchema, canonicalization) 查冻结 profile，不重算、不迁移。
 *
 * M3 落地时应把这张表并入 shared/graph-primitives.js，本文件届时删除或降为测试夹具。
 */

const prim = require('../../shared/graph-primitives');

function uniq(list) {
  const out = [];
  for (const item of list) if (out.indexOf(item) === -1) out.push(item);
  return out;
}

const V4_ENUMS = {
  nodeTypes: prim.NODE_TYPES.slice(),
  edgeTypes: prim.EDGE_TYPES.slice(),
  nodeStatuses: prim.NODE_STATUSES.slice(),
  strengths: prim.EVIDENCE_STRENGTHS.slice(),
};

const V5_ENUMS = {
  nodeTypes: uniq(V4_ENUMS.nodeTypes.concat(['Conflict'])),
  edgeTypes: uniq(V4_ENUMS.edgeTypes.concat(['conflicts-with'])),
  nodeStatuses: uniq(V4_ENUMS.nodeStatuses.concat(['open', 'resolved', 'dismissed', 'superseded'])),
  strengths: uniq(V4_ENUMS.strengths.concat(['unknown'])),
};

const V4_PROFILE = {
  graphSchema: 'node-graph/v4',
  canonicalization: 'canonicalization/v2',
  enums: V4_ENUMS,
};

const V5_PROFILE = {
  graphSchema: 'node-graph/v5',
  canonicalization: 'canonicalization/v3',
  enums: V5_ENUMS,
};

const FROZEN_PROFILES = [V4_PROFILE, V5_PROFILE];

function profileKey(graphSchema, canonicalization) {
  return graphSchema + '|' + canonicalization;
}

function profileFor(graphSchema, canonicalization) {
  for (const profile of FROZEN_PROFILES) {
    if (profile.graphSchema === graphSchema && profile.canonicalization === canonicalization) return profile;
  }
  return null;
}

function specsFor(profile) {
  const nodeSpec = Object.assign({}, prim.NODE_FIELD_SPEC, {
    type: Object.assign({}, prim.NODE_FIELD_SPEC.type, { values: profile.enums.nodeTypes }),
    status: Object.assign({}, prim.NODE_FIELD_SPEC.status, { values: profile.enums.nodeStatuses }),
    evidenceStrength: Object.assign({}, prim.NODE_FIELD_SPEC.evidenceStrength, { values: profile.enums.strengths }),
  });
  const edgeSpec = Object.assign({}, prim.EDGE_FIELD_SPEC, {
    type: Object.assign({}, prim.EDGE_FIELD_SPEC.type, { values: profile.enums.edgeTypes }),
    evidenceStrength: Object.assign({}, prim.EDGE_FIELD_SPEC.evidenceStrength, { values: profile.enums.strengths }),
  });
  return { nodeSpec, edgeSpec };
}

function normalizeKeyField(field, value) {
  if (typeof value !== 'string') {
    throw new prim.CanonError('E_CANON_KEY_FIELD', field + ' must be a string');
  }
  const normalized = value.normalize('NFC');
  if (normalized === '') throw new prim.CanonError('E_CANON_KEY_FIELD', field + ' must not be empty');
  return normalized;
}

function normalizeField(field, spec, value) {
  if (value === undefined) {
    if (spec.required) throw new prim.CanonError('E_CANON_REQUIRED', field + ' is required');
    return spec.default;
  }
  switch (spec.kind) {
    case 'key': {
      const normalized = normalizeKeyField(field, value);
      if (spec.forbidden && spec.forbidden.indexOf(normalized) !== -1) {
        throw new prim.CanonError('E_CANON_ENUM',
          field + ' must not be one of ' + spec.forbidden.join(' | ') + ', got ' + JSON.stringify(value));
      }
      return normalized;
    }
    case 'enum': {
      const normalized = normalizeKeyField(field, value);
      if (spec.values.indexOf(normalized) === -1) {
        throw new prim.CanonError('E_CANON_ENUM',
          field + ' must be one of ' + spec.values.join(' | ') + ', got ' + JSON.stringify(value));
      }
      return normalized;
    }
    case 'string':
      if (typeof value !== 'string') throw new prim.CanonError('E_CANON_UNSUPPORTED', field + ' must be a string');
      return value;
    case 'nullableString':
      if (value === null) return null;
      if (typeof value !== 'string') throw new prim.CanonError('E_CANON_UNSUPPORTED', field + ' must be a string or null');
      return value;
    case 'time':
      if (value === undefined || value === null) return null;
      if (typeof value === 'number') {
        if (!Number.isInteger(value)) {
          throw new prim.CanonError('E_CANON_TIME', field + ' must be an integer (schema-declared unit), got ' + value);
        }
        return value;
      }
      if (typeof value === 'string') return prim.toEpochDay(value);
      throw new prim.CanonError('E_CANON_TIME', field + ' must be null, an integer, or a date-shaped string');
    case 'value':
      return value;
    default:
      throw new prim.CanonError('E_CANON_UNSUPPORTED', 'unknown field kind ' + spec.kind);
  }
}

function projectRecord(record, fields, spec, kindLabel) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    throw new prim.CanonError('E_CANON_UNSUPPORTED', kindLabel + ' must be a plain object');
  }
  for (const key of Object.keys(record)) {
    if (fields.indexOf(key) === -1) {
      throw new prim.CanonError('E_CANON_UNKNOWN_FIELD',
        kindLabel + ' has field ' + JSON.stringify(key) + ', which is not in ' + fields.join('/'));
    }
  }
  const projected = {};
  for (const field of fields) projected[field] = normalizeField(field, spec[field], record[field]);
  return projected;
}

function canonicalNodeBytesWithProfile(node, profile) {
  return prim.canonicalBytes(projectRecord(node, prim.NODE_FIELDS, specsFor(profile).nodeSpec, 'node'));
}

function canonicalEdgeBytesWithProfile(edge, profile) {
  return prim.canonicalBytes(projectRecord(edge, prim.EDGE_FIELDS, specsFor(profile).edgeSpec, 'edge'));
}

/** 按 (graphSchema, canonicalization) 分派回执；不匹配的组合直接拒绝。 */
function verifyReceiptProfile(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return { ok: false, code: 'E_RECEIPT_MALFORMED', reason: 'receipt must be a plain object' };
  }
  const profile = profileFor(receipt.graphSchema, receipt.canonicalization);
  if (!profile) {
    return {
      ok: false,
      code: 'E_PROFILE_MISMATCH',
      reason: 'no frozen profile for (' + receipt.graphSchema + ', ' + receipt.canonicalization + ')',
    };
  }
  if (receipt.projectionVersion !== undefined && receipt.projectionVersion !== profile.graphSchema) {
    return {
      ok: false,
      code: 'E_PROFILE_MISMATCH',
      reason: 'projectionVersion ' + JSON.stringify(receipt.projectionVersion)
        + ' does not match graphSchema ' + JSON.stringify(profile.graphSchema),
    };
  }
  return { ok: true, profile };
}

module.exports = {
  V4_ENUMS,
  V5_ENUMS,
  V4_PROFILE,
  V5_PROFILE,
  FROZEN_PROFILES,
  profileKey,
  profileFor,
  canonicalNodeBytesWithProfile,
  canonicalEdgeBytesWithProfile,
  verifyReceiptProfile,
};
