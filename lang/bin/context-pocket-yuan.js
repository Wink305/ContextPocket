#!/usr/bin/env node
'use strict';

/**
 * ContextPocket Yuan CLI
 *
 * Workspace / repo-map / context commands. Pocket read/write stays in the
 * standard ContextPocket/ format; this entry point only adds the workspace layer.
 *
 * Zero-dependency. Works with Node.js 14+.
 */

const path = require('path');
const fs = require('fs');
const { runQuanCli } = require('../lib/quan-bridge');
const { bootstrap } = require('../lib/bootstrap');
const {
  HELP_GROUPS,
  HELP_OPTIONS,
  commandHelp,
} = require('../lib/help');
const {
  findWorkspaceRoot,
  readManifest,
  initWorkspace,
  addPocket,
  removePocket,
  listPockets,
  statusWorkspace,
  recallRef,
} = require('../lib/workspace');
const { updateMap, viewMap, verifyMap } = require('../lib/repomap');
const { buildContext, buildExplain } = require('../lib/context');
const { buildRecap } = require('../lib/recap');
const { describeSchema, storeStatus, overlapReport } = require('../lib/workspace-graph');
const { forgetWorkspace } = require('../lib/forget');
const { consolidateWorkspace } = require('../lib/consolidate');
const { mergeWorkspace } = require('../lib/merge-workspace');
const { indexWorkspace, searchWorkspaceIndexed } = require('../lib/workspace-index');
const {
  buildKnowledge,
  applyKnowledge,
  listKnowledge,
  viewKnowledge,
  verifyKnowledge,
} = require('../lib/workspace-knowledge');
const { renderKnowledgeNote } = require('../lib/knowledge-core');
const { auditWorkspace } = require('../lib/audit');
const { reviewWorkspace } = require('../lib/memory-workspace');
const { decayWorkspace } = require('../lib/decay');
const { captureWorkspace } = require('../lib/capture');
const { resolveMode } = require('../lib/modes');
const { verifyWorkspace, repairWorkspace } = require('../lib/diagnostics');
const {
  listRelations,
  ledgerRelations,
  verifyRelations,
  addRelation,
  confirmRelation,
  retractRelation,
  rebindRelation,
} = require('../lib/workspace-relations');
const { workspaceQuery } = require('../lib/workspace-retrieval');
const { pkgVersion } = require('../lib/version');

const VERSION = pkgVersion();

function parseCli(argv) {
  const args = argv.slice(2);
  const result = { command: null, action: null, positional: [], options: {} };
  if (args.length === 0) return result;

  if (!args[0].startsWith('-')) {
    result.command = args[0];
    let rest = args.slice(1);
    if (rest.length > 0 && !rest[0].startsWith('-')) {
      result.action = rest[0];
      rest = rest.slice(1);
    }
    for (let i = 0; i < rest.length; i++) {
      const token = rest[i];
      if (token === '--') {
        result.positional.push(...rest.slice(i + 1));
        break;
      }
      if (!token.startsWith('-')) {
        result.positional.push(token);
        continue;
      }
      const name = token.replace(/^-+/, '');
      const eq = name.indexOf('=');
      if (eq >= 0) {
        result.options[name.slice(0, eq)] = name.slice(eq + 1);
        continue;
      }
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        result.options[name] = next;
        i += 1;
      } else {
        result.options[name] = true;
      }
    }
  } else {
    // --version / --help 这类裸旗标
    for (const token of args) result.options[token.replace(/^-+/, '')] = true;
  }
  return result;
}

function emitJson(data, code) {
  process.stdout.write(JSON.stringify(data) + '\n');
  if (code !== undefined) process.exitCode = code;
}

function fail(options, message) {
  if (options && options.json) emitJson({ ok: false, error: message }, 1);
  else {
    process.stderr.write('Error: ' + message + '\n');
    process.exitCode = 1;
  }
}

function workspaceRootFor(options, mustExist = true) {
  const start = options.dir ? path.resolve(options.dir) : process.cwd();
  const found = findWorkspaceRoot(start);
  if (found) return found;
  if (!mustExist) return start;
  throw new Error('No contextpocket.workspace.json found from ' + start + ' (run "context-pocket-yuan workspace init")');
}

function printHelp(options) {
  if (options.json) {
    emitJson({
      ok: true,
      name: 'context-pocket-yuan',
      edition: VERSION.edition,
      display: VERSION.display,
      groups: HELP_GROUPS.map((group) => ({
        group: group.group,
        commands: group.commands.map(([command, summary]) => ({ command, summary })),
      })),
      options: HELP_OPTIONS.map(([option, summary]) => ({ option, summary })),
    });
    return;
  }
  process.stdout.write('\n  ContextPocket Yuan ' + VERSION.display + '\n\n');
  for (const group of HELP_GROUPS) {
    process.stdout.write('  ' + group.group + '\n');
    for (const [command, summary] of group.commands) {
      process.stdout.write('    ' + command.padEnd(18) + summary + '\n');
    }
    process.stdout.write('\n');
  }
  process.stdout.write('  Options\n');
  for (const [option, summary] of HELP_OPTIONS) {
    process.stdout.write('    ' + option.padEnd(18) + summary + '\n');
  }
  process.stdout.write('\n');
}

function printVersion(options) {
  if (options.json) {
    emitJson({
      ok: true,
      name: 'context-pocket-yuan',
      version: VERSION.version,
      display: VERSION.display,
      edition: VERSION.edition,
      source: VERSION.source,
      node: process.version,
    });
    return;
  }
  process.stdout.write('\n  ContextPocket Yuan ' + VERSION.display + '\n');
  process.stdout.write('    version: ' + VERSION.version + ' (source: ' + VERSION.source + ')\n\n');
}

function handleWorkspaceKnowledge(root, options) {
  const sub = (options.positional || [])[0] || 'list';

  if (sub === 'build') {
    const result = buildKnowledge(root);
    if (options.json) {
      emitJson({ ok: true, action: 'build', ...result, proposals: result.proposals.slice(0, 50) });
      return;
    }
    process.stdout.write('\n  Knowledge build · ' + result.counts.add + ' add · '
      + result.counts.update + ' update · ' + result.counts.duplicate + ' duplicate · '
      + result.counts.conflict + ' conflict\n');
    for (const proposal of result.proposals.slice(0, 20)) {
      process.stdout.write('    [' + proposal.proposal + '] ' + proposal.topic + ' · '
        + proposal.title + ' (' + proposal.kind + ')\n');
    }
    if (result.proposals.length > 20) {
      process.stdout.write('    … ' + (result.proposals.length - 20) + ' more (use --json)\n');
    }
    process.stdout.write('\n');
    return;
  }

  if (sub === 'apply') {
    if (!options.yes) {
      const plan = buildKnowledge(root);
      if (options.json) {
        emitJson({ ok: true, action: 'apply', applied: false, counts: plan.counts, proposals: plan.proposals.slice(0, 50) });
        return;
      }
      process.stdout.write('\n  Knowledge apply (plan)\n');
      process.stdout.write('    ' + plan.counts.add + ' add · ' + plan.counts.update + ' update · '
        + plan.counts.duplicate + ' duplicate · ' + plan.counts.conflict + ' conflict\n');
      process.stdout.write('    pass --yes to write knowledge/ (draft by default; add --activate to promote)\n\n');
      return;
    }
    const result = applyKnowledge(root, { activate: !!options.activate });
    if (options.json) { emitJson({ ok: true, action: 'apply', ...result, notes: undefined }); return; }
    process.stdout.write('\n  Knowledge apply' + (result.applied ? '' : ' (no changes)') + '\n');
    process.stdout.write('    +' + result.added + ' added · ~' + result.updated + ' updated · '
      + result.activated + ' active · ' + result.skipped + ' skipped\n');
    if (result.conflicts > 0 || result.duplicates > 0) {
      process.stdout.write('    conflicts ' + result.conflicts + ' · duplicates ' + result.duplicates
        + ' — kept for human review\n');
    }
    if (result.missingSources.length > 0) {
      process.stdout.write('    ⚠️  missing sources: ' + [...new Set(result.missingSources)].join(', ') + '\n');
    }
    process.stdout.write('\n');
    return;
  }

  if (sub === 'list') {
    const result = listKnowledge(root, {
      status: options.status,
      kind: options.kind,
      topic: options.topic,
      limit: options.limit === undefined ? 20 : parseInt(options.limit, 10),
    });
    if (options.json) { emitJson({ ok: true, action: 'list', ...result }); return; }
    process.stdout.write('\n  Knowledge · ' + result.total + ' note(s)\n');
    for (const note of result.results) {
      process.stdout.write('    ' + note.id + '  ' + note.status.padEnd(10) + note.kind.padEnd(10)
        + note.topic.padEnd(24) + note.title + '\n');
    }
    if (result.total > result.results.length) {
      process.stdout.write('    … ' + (result.total - result.results.length) + ' more\n');
    }
    process.stdout.write('\n');
    return;
  }

  if (sub === 'view') {
    const id = (options.positional || [])[1] || options.id;
    if (!id) throw new Error('usage: workspace knowledge view <K-id>');
    const note = viewKnowledge(root, id);
    if (!note) throw new Error('knowledge note not found: ' + id);
    if (options.json) { emitJson({ ok: true, action: 'view', note }); return; }
    process.stdout.write('\n' + renderKnowledgeNote(note) + '\n');
    return;
  }

  if (sub === 'verify') {
    const result = verifyKnowledge(root);
    if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }
    process.stdout.write('\n  Knowledge verify: ' + (result.ok ? 'ok' : 'failed') + ' · '
      + result.notes + ' note(s)\n');
    for (const issue of result.issues.slice(0, 30)) {
      process.stdout.write('    ' + (issue.severity === 'error' ? '❌' : '⚠️') + ' '
        + (issue.message || issue.problem || issue.code) + '\n');
    }
    if (result.issues.length > 30) process.stdout.write('    … ' + (result.issues.length - 30) + ' more\n');
    process.stdout.write('\n');
    if (!result.ok) process.exitCode = 1;
    return;
  }

  throw new Error('unknown workspace knowledge action: ' + sub);
}

function handleWorkspaceRelations(root, options) {
  const positional = options.positional || [];
  const sub = positional[0] || 'list';
  const rest = positional.slice(1);
  const failRelation = (error) => {
    const payload = {
      ok: false,
      action: 'relations',
      sub,
      code: (error && error.code) || 'RELATIONS_ERROR',
      error: error && error.message ? error.message : String(error),
    };
    if (error && error.candidates) payload.candidates = error.candidates;
    if (options.json) emitJson(payload, 1);
    else {
      process.stderr.write('Error: ' + payload.error + '\n');
      process.exitCode = 1;
    }
  };
  const emit = (payload, code) => {
    if (options.json) { emitJson(payload, code === undefined ? 0 : code); return; }
    if (sub === 'list') {
      process.stdout.write('\n  Relations · ' + payload.counts.total + ' total · source '
        + (payload.sourcePresent ? 'present' : 'missing (never created automatically)') + '\n');
      for (const entry of payload.entries) {
        process.stdout.write('    ' + entry.id + '  ' + entry.status.padEnd(10) + entry.relation.type.padEnd(14)
          + entry.relation.basis.padEnd(10) + (entry.pinPolicy || '-').padEnd(12)
          + entry.relation.from.pocket + ':' + entry.relation.from.id + ' → '
          + entry.relation.to.pocket + ':' + entry.relation.to.id + '\n');
      }
      for (const warning of payload.warnings || []) {
        process.stdout.write('    ⚠️  ' + warning.code + ': ' + warning.message + '\n');
      }
      process.stdout.write('\n');
      return;
    }
    if (sub === 'ledger') {
      process.stdout.write('\n  Relation ledger · ' + payload.ledger.ledgerVersion
        + ' · source ' + payload.ledger.sourceDigest + ' · ' + payload.ledger.entries.length + ' entries'
        + (payload.written ? ' · written ' + payload.file : ' · preview only (add --apply to write the cache)') + '\n');
      for (const warning of payload.ledger.warnings || []) {
        process.stdout.write('    ⚠️  ' + warning.code + ': ' + warning.message + '\n');
      }
      process.stdout.write('\n');
      return;
    }
    if (sub === 'verify') {
      process.stdout.write('\n  Relations verify: ' + (payload.ok ? 'ok' : 'failed') + ' · '
        + payload.entries + ' entr(ies)\n');
      for (const issue of payload.issues || []) process.stdout.write('    ❌ ' + issue.code + ': ' + issue.message + '\n');
      for (const warning of payload.warnings || []) process.stdout.write('    ⚠️  ' + warning.code + ': ' + warning.message + '\n');
      process.stdout.write('\n');
      return;
    }
    if (payload.applied) {
      process.stdout.write('\n  ✅ ' + payload.sub + ' ' + payload.relation.id + ' · ' + payload.relation.doc.status
        + ' · written ' + payload.file + '\n\n');
    } else {
      process.stdout.write('\n  Preview ' + payload.sub + ' ' + payload.preview.relation.id + ' · '
        + payload.preview.relation.doc.status + ' · ' + (payload.preview.willCreate ? 'will create ' : 'updates ')
        + payload.preview.file + '\n');
      process.stdout.write('    ' + payload.preview.relation.doc.from.pocket + ':' + payload.preview.relation.doc.from.id
        + ' → ' + payload.preview.relation.doc.to.pocket + ':' + payload.preview.relation.doc.to.id
        + ' · ' + payload.preview.relation.doc.type + ' · ' + payload.preview.relation.doc.basis + '\n');
      process.stdout.write('    (preview only — re-run with --apply --approve to write)\n\n');
    }
  };

  try {
    if (sub === 'list') { emit(listRelations(root)); return; }
    if (sub === 'ledger') { emit(ledgerRelations(root, { apply: !!options.apply })); return; }
    if (sub === 'verify') {
      const result = verifyRelations(root);
      emit(result, result.ok ? 0 : 1);
      return;
    }
    if (sub === 'add') {
      const result = addRelation(root, {
        from: options.from !== undefined ? options.from : rest[0],
        to: options.to !== undefined ? options.to : rest[1],
        type: options.type,
        basis: options.basis,
        status: options.status,
        evidence: options.evidence,
        approvedBy: options['approved-by'],
        validFrom: options['valid-from'],
        supersedes: options.supersedes,
        pinPolicy: options['pin-policy'],
      }, { apply: !!options.apply, approve: !!options.approve });
      emit(result);
      return;
    }
    if (sub === 'confirm' || sub === 'retract' || sub === 'rebind') {
      const id = options.id !== undefined ? options.id : rest[0];
      if (!id) throw new Error('relation id is required: workspace relations ' + sub + ' <REL-id>');
      const gate = { apply: !!options.apply, approve: !!options.approve };
      if (sub === 'confirm') {
        emit(confirmRelation(root, id, {
          approvedBy: options['approved-by'],
          validFrom: options['valid-from'],
        }, gate));
      } else if (sub === 'retract') {
        emit(retractRelation(root, id, {}, gate));
      } else {
        emit(rebindRelation(root, id, {
          from: options.from !== undefined ? options.from : rest[1],
          to: options.to !== undefined ? options.to : rest[2],
          type: options.type,
          basis: options.basis,
          evidence: options.evidence,
          approvedBy: options['approved-by'],
          validFrom: options['valid-from'],
        }, gate));
      }
      return;
    }
    throw new Error('unknown relations action: ' + sub);
  } catch (error) {
    failRelation(error);
  }
}

function handleWorkspaceQuery(root, options) {
  const positional = options.positional || [];
  const name = positional[0];
  const arg = positional[1];
  const failQuery = (error) => {
    const payload = {
      ok: false,
      action: 'query',
      query: name || null,
      code: (error && error.code) || 'INVALID_QUERY',
      error: error && error.message ? error.message : String(error),
    };
    if (error && error.candidates) payload.candidates = error.candidates;
    if (options.json) emitJson(payload, 1);
    else {
      process.stderr.write('Error: ' + payload.error + '\n');
      if (payload.candidates) {
        for (const candidate of payload.candidates) {
          process.stderr.write('    candidate pocket: ' + candidate.pocket + '\n');
        }
      }
      process.exitCode = 1;
    }
  };
  if (!name) { failQuery(new Error('usage: workspace query <named-query> [arg]')); return; }
  const args = {};
  if (name === 'deps-of' || name === 'evidence-for') {
    args.node = arg !== undefined ? arg : options.node;
  } else if (name === 'claims-by-file') {
    args.path = arg !== undefined ? arg : options.path;
  } else if (name === 'active-at') {
    args.asOf = arg !== undefined ? arg : options['as-of'];
  }
  try {
    const result = workspaceQuery(root, name, args, {
      pockets: options.pockets || options.pocket,
      maxNodes: options['max-nodes'],
      maxEdges: options['max-edges'] !== undefined ? options['max-edges'] : options['max-visited'],
      maxDepth: options['max-depth'],
      limit: options.limit,
      asOf: options['as-of'],
    });
    if (options.json) { emitJson(result, 0); return; }
    process.stdout.write('\n  Workspace query ' + name + ' · ' + result.pockets.length + ' pocket(s) · '
      + result.nodes.length + ' node(s) · ' + result.edges.length + ' edge(s)'
      + (result.truncated ? ' · truncated' : '') + '\n');
    process.stdout.write('    retrieval ' + result.retrieval.id.slice(0, 23) + '… · ledger '
      + String(result.retrieval.ledgerVersion).slice(0, 23) + '…\n');
    for (const node of result.nodes) {
      process.stdout.write('    ' + node.workspaceNodeKey + '  [' + node.type + '] ' + (node.label || '') + '\n');
    }
    for (const item of result.crossPocket.expanded) {
      process.stdout.write('    ↳ explicit ' + item.relationId + ' ' + item.type + ': ' + item.from + ' → ' + item.to + '\n');
    }
    for (const item of result.omissions) {
      process.stdout.write('    … omitted (' + (item.pocket || 'workspace') + '): ' + item.reason
        + (item.count !== null && item.count !== undefined ? ' x' + item.count : '') + '\n');
    }
    process.stdout.write('\n');
  } catch (error) {
    failQuery(error);
  }
}

function cmdWorkspace(options) {
  const action = options.action || 'list';

  if (action === 'init') {
    const root = workspaceRootFor(options, false);
    const result = initWorkspace(root, { name: options.name });
    if (options.json) {
      emitJson({ ok: true, root: result.root, file: result.file, name: result.manifest.name, pockets: 0 });
    } else {
      process.stdout.write('\n  Workspace created: ' + result.root + '\n');
      process.stdout.write('     File: ' + result.file + '\n\n');
    }
    return;
  }

  const root = workspaceRootFor(options);

  if (action === 'add') {
    const [name, pocketPath] = options.positional;
    if (!name || !pocketPath) throw new Error('usage: workspace add <name> <path>');
    const projectPath = path.resolve(root, pocketPath);
    const isPocketPath = path.basename(projectPath) === 'ContextPocket'
      && fs.existsSync(path.join(projectPath, 'log.md'));
    if (options.bootstrap && !isPocketPath) {
      bootstrap(projectPath, {
        projectType: options['project-type'],
        mode: options.mode,
        language: options.language,
        gitignore: options.gitignore !== undefined
          ? options.gitignore !== 'false' && options.gitignore !== false
          : undefined,
      });
    }
    const result = addPocket(root, name, projectPath);
    if (options.json) emitJson({ ok: true, root, name: result.name, path: result.path, bootstrapped: !!options.bootstrap });
    else process.stdout.write('\n  Added ' + result.name + ' → ' + result.path + '\n\n');
    return;
  }

  if (action === 'remove') {
    const [name] = options.positional;
    if (!name) throw new Error('usage: workspace remove <name>');
    const result = removePocket(root, name);
    if (options.json) emitJson({ ok: true, root, removed: result.removed });
    else process.stdout.write('\n  Removed ' + result.removed + '\n\n');
    return;
  }

  if (action === 'list') {
    const result = listPockets(root);
    if (options.json) {
      emitJson({
        ok: true,
        root,
        name: result.manifest.name,
        count: result.pockets.length,
        pockets: result.pockets,
      });
      return;
    }
    process.stdout.write('\n  Workspace ' + result.manifest.name + ' · ' + result.pockets.length + ' pocket(s)\n');
    for (const pocket of result.pockets) {
      const state = pocket.ok ? 'T' + pocket.latestT + ' · ' + pocket.blocks + ' block(s)' : 'unavailable';
      process.stdout.write('    ' + pocket.name.padEnd(12) + state + '  ' + pocket.path + '\n');
    }
    process.stdout.write('\n');
    return;
  }

  if (action === 'graph') {
    const result = storeStatus(root, { deep: !!options.deep });
    if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }
    process.stdout.write('\n  Workspace graph store' + (result.deep ? ' (deep)' : '') + '\n');
    for (const pocket of result.pockets) {
      let line = '    ' + pocket.name + ': ' + pocket.status;
      if (pocket.status === 'fresh') {
        line += ' · ' + pocket.nodes + ' node(s) · ' + pocket.edges + ' edge(s)'
          + ' · ' + String(pocket.graphRoot || '').slice(0, 20) + '… (leaf ' + pocket.leafCount + ')';
      } else if (pocket.status === 'missing') {
        line += ' (run "pocket ' + pocket.name + ' graph rebuild")';
      } else if (pocket.reason) {
        line += ' — ' + pocket.reason;
      }
      process.stdout.write(line + '\n');
      if (pocket.deep && !pocket.deep.ok && pocket.deep.issues) {
        for (const issue of pocket.deep.issues.slice(0, 3)) {
          process.stdout.write('      ' + (issue.problem || issue) + '\n');
        }
      }
    }
    const parts = Object.keys(result.summary)
      .filter((key) => key !== 'pockets' && result.summary[key] > 0)
      .sort()
      .map((key) => key + ' ' + result.summary[key]);
    process.stdout.write('\n    ' + result.summary.pockets + ' pocket(s) · ' + parts.join(' · ') + '\n\n');
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (action === 'overlap') {
    const result = overlapReport(root, {
      minSimilarity: options['min-similarity'],
      limit: options.limit,
    });
    if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }
    process.stdout.write('\n  Workspace overlap (retrieval aid, not evidence)\n');
    for (const pocket of result.pockets) {
      process.stdout.write('    ' + pocket.name + ': ' + pocket.assertions + ' assertion(s)\n');
    }
    for (const row of result.skipped) {
      process.stdout.write('    ' + row.name + ': skipped — ' + row.reason + '\n');
    }
    if (result.pairs.length === 0) {
      process.stdout.write('\n    no pair at or above ' + result.threshold + '\n\n');
    } else {
      process.stdout.write('\n');
      for (const pair of result.pairs) {
        process.stdout.write('    ' + pair.a + ':' + pair.idA + ' ↔ ' + pair.b + ':' + pair.idB
          + ' · exact ' + pair.jaccard + ' · minhash ' + pair.minhash
          + ' · ' + (pair.confirmed ? 'confirmed' : 'below threshold on exact recheck') + '\n');
      }
      process.stdout.write('\n    ' + result.pairs.length + ' shown / ' + result.total + ' candidate(s)'
        + (result.truncated ? ' · truncated at limit ' + result.limit : '') + '\n\n');
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (action === 'status') {    const result = statusWorkspace(root, { health: true });
    if (options.json) { emitJson(Object.assign({ ok: true }, result)); return; }
    process.stdout.write('\n  Workspace ' + result.name + '\n');
    for (const pocket of result.pockets) {
      if (!pocket.ok) {
        process.stdout.write('    ' + pocket.name + ': ' + (pocket.error || 'unavailable') + '\n');
        continue;
      }
      process.stdout.write('    ' + pocket.name + ': T' + pocket.latestT
        + ' · ' + pocket.blocks + ' block(s) · ' + pocket.openRequirements + ' open req · '
        + pocket.adrs + ' ADR\n');
    }
    const index = result.health.index;
    const map = result.health.repoMap;
    process.stdout.write('    Health\n');
    process.stdout.write('      index: ' + (index.present
      ? (index.fresh ? 'fresh' : 'stale') + ' · ' + index.docsCount + ' doc(s)'
      : 'missing') + (index.present ? '' : ' (run "workspace index")') + '\n');
    process.stdout.write('      repo map: ' + (map.present
      ? map.files + ' file(s) · ' + map.symbols + ' symbol(s)'
      : 'missing') + (map.present ? '' : ' (run "map update")') + '\n');
    const graph = result.health.graph;
    process.stdout.write('      graph: ' + (graph.present
      ? (graph.fresh ? 'fresh' : 'stale') + ' · ' + graph.nodes + ' node(s) · '
        + graph.crossPocketEdges + ' cross-pocket edge(s)'
      : 'missing') + (graph.present ? '' : ' (run "context build --expand 1")') + '\n');
    const knowledge = result.health.knowledge;
    if (knowledge) {
      process.stdout.write('      knowledge: ' + (knowledge.present
        ? knowledge.notes + ' note(s) · ' + knowledge.active + ' active'
          + (knowledge.draft ? ' · ' + knowledge.draft + ' draft' : '')
          + (knowledge.disputed ? ' · ' + knowledge.disputed + ' disputed' : '')
          + (knowledge.indexDrift ? ' · index drift' : '')
        : 'missing') + (knowledge.present ? '' : ' (run "workspace knowledge build")') + '\n');
    }
    process.stdout.write('\n');
    return;
  }

  if (action === 'index') {
    const result = indexWorkspace(root, { rebuild: !!options.rebuild });
    if (options.json) { emitJson(result); return; }
    process.stdout.write('\n  Workspace index · ' + result.workspace + '\n');
    process.stdout.write('    Docs: ' + result.docsCount + ' · terms: ' + result.termsCount
      + ' · pockets: ' + result.pockets + '\n');
    process.stdout.write('    ' + (result.unchanged ? 'unchanged' : 'rebuilt')
      + ' · ' + result.rebuiltPockets + ' pocket(s) rescanned · '
      + result.reusedPockets + ' reused · ' + result.tookMs + 'ms\n');
    process.stdout.write('    ' + result.path + '\n\n');
    return;
  }

  if (action === 'search') {
    const keyword = (options.positional || []).join(' ').trim();
    const mode = resolveMode(options);
    const limit = options.limit !== undefined ? options.limit : mode.profile.searchLimit;
    const result = searchWorkspaceIndexed(root, keyword, {
      limit,
      pockets: options.pockets || options.pocket,
      types: options.type,
      noIndex: !!options['no-index'],
      rebuildIndex: !!options['rebuild-index'],
    });
    if (options.json) { emitJson(result); return; }
    process.stdout.write('\n  Workspace search: "' + result.keyword + '" · ' + result.total
      + ' match(es) · ' + result.mode + '\n');
    for (const row of result.results) {
      process.stdout.write('    ' + (row.pocket + ':' + row.id).padEnd(18) + '[' + row.type + '] ' + row.label + '\n');
    }
    if (result.hasMore) process.stdout.write('    … ' + (result.total - result.count) + ' more\n');
    process.stdout.write('\n');
    return;
  }

  if (action === 'recall') {
    const [ref] = options.positional;
    const result = recallRef(root, ref);
    if (options.json) { emitJson(result); return; }
    process.stdout.write('\n  ' + result.pocket + ':T' + result.block.id + ' · ' + result.block.gist + '\n');
    for (const [section, value] of Object.entries(result.block.sections || {})) {
      process.stdout.write('\n  ' + section + '\n');
      for (const line of Array.isArray(value) ? value : [value]) process.stdout.write('    - ' + line + '\n');
    }
    process.stdout.write('\n');
    return;
  }

  if (action === 'verify') {
    const result = verifyWorkspace(root, { deep: !!options.deep });
    if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }
    process.stdout.write('\n  Workspace verify: ' + (result.ok ? 'ok' : 'failed') + ' · '
      + result.pockets + ' pocket(s) · ' + (result.deep ? 'deep' : 'shallow') + '\n');
    for (const error of result.errors) process.stdout.write('    ❌ ' + error + '\n');
    for (const warning of result.warnings) process.stdout.write('    ⚠️  ' + warning + '\n');
    process.stdout.write('\n');
    if (!result.ok) process.exitCode = 1;
    return;
  }

  if (action === 'repair') {
    const result = repairWorkspace(root, { apply: !!options.apply });
    if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }
    process.stdout.write('\n  Workspace repair ' + (options.apply ? '(applied)' : '(plan)') + '\n');
    if (options.apply) {
      for (const item of result.applied) process.stdout.write('    ✅ ' + item.id + (item.count !== undefined ? ' · ' + item.count + ' file(s)' : '') + '\n');
      for (const item of result.skipped) process.stdout.write('    ↳ manual: ' + item.command + '  (' + item.reason + ')\n');
    } else {
      for (const item of result.actions) {
        process.stdout.write('    ' + (item.safe ? '✅ safe' : '↳ manual') + '  ' + item.command + '  (' + item.reason + ')\n');
      }
      if (result.actions.length === 0) process.stdout.write('    (nothing to repair)\n');
    }
    process.stdout.write('\n');
    return;
  }

  if (action === 'knowledge') {
    handleWorkspaceKnowledge(root, options);
    return;
  }

  if (action === 'relations') {
    handleWorkspaceRelations(root, options);
    return;
  }

  if (action === 'query') {
    handleWorkspaceQuery(root, options);
    return;
  }

  throw new Error('unknown workspace action: ' + action);
}

function cmdMap(options) {
  const action = options.action || 'view';
  const root = workspaceRootFor(options);
  if (action === 'update') {
    const result = updateMap(root);
    if (options.json) emitJson(Object.assign({ ok: true }, result, { map: undefined }));
    else process.stdout.write('\n  Repo map updated: ' + result.count + ' file(s)'
      + ' · ' + result.reused + ' reused · ' + result.rescanned + ' rescanned'
      + (result.truncated ? ' (truncated at maxFiles)' : '') + '\n     ' + result.path + '\n\n');
    return;
  }
  if (action === 'view') {
    const result = viewMap(root, { limit: options.limit });
    if (options.json) { emitJson(result); return; }
    process.stdout.write('\n  Repo map · ' + result.files + ' file(s) · ' + result.symbols + ' symbol(s)\n');
    for (const row of result.rows) {
      process.stdout.write('    ' + row.path + (row.symbols.length ? ' — ' + row.symbols.join(', ') : '') + '\n');
    }
    process.stdout.write('\n');
    return;
  }
  if (action === 'verify') {
    const result = verifyMap(root);
    if (options.json) emitJson(result, result.ok ? 0 : 1);
    else {
      process.stdout.write('\n  Repo map verify: ' + (result.ok ? 'in sync' : 'drift') + '\n');
      for (const key of ['added', 'removed', 'changed']) {
        if (result[key] && result[key].length > 0) process.stdout.write('    ' + key + ': ' + result[key].join(', ') + '\n');
      }
      process.stdout.write('\n');
    }
    if (!result.ok) process.exitCode = 1;
    return;
  }
  throw new Error('unknown map action: ' + action);
}

function cmdContext(options) {
  const root = workspaceRootFor(options);
  if (options.schema) {
    const info = describeSchema(root);
    if (options.json) { emitJson(info); return; }
    process.stdout.write('\n'
      + '  workspace graph schema: ' + info.schema + '\n'
      + '  version: ' + info.version + '  collected: ' + info.collected + '\n'
      + '  cache: ' + info.cache.path + ' (' + (info.cache.exists ? 'present' : 'missing') + ')\n'
      + '  nodes: ' + info.vocabulary.nodes.join(', ') + '\n'
      + '  edges: ' + info.vocabulary.edges.join(', ') + '\n'
      + '  ' + info.note + '\n\n');
    return;
  }
  const action = options.action || 'build';
  const mode = resolveMode(options);
  const params = {
    maxTokens: options['max-tokens'] !== undefined ? options['max-tokens'] : mode.profile.maxTokens,
    query: options.query,
    includeRepoMap: options['no-repo-map']
      ? false
      : (mode.profile.includeRepoMap !== undefined ? mode.profile.includeRepoMap : true),
    knowledge: options['no-knowledge'] ? false : true,
    expand: options.expand,
    asOf: options['as-of'],
    graphEdges: options['graph-edges'],
    graphNearDays: options['graph-near-days'],
  };
  if (action === 'build') {
    const result = buildContext(root, params);
    if (options.json) { emitJson(result); return; }
    process.stdout.write('\n' + result.content + '\n');
    return;
  }
  if (action === 'explain') {
    const result = buildExplain(root, params);
    if (options.json) { emitJson(result); return; }
    process.stdout.write('\n' + result.content + '\n');
    return;
  }
  throw new Error('unknown context action: ' + action);
}

function positiveInt(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function cmdRecap(options) {
  const root = workspaceRootFor(options);
  const mode = resolveMode(options);
  const result = buildRecap(root, {
    sinceT: positiveInt(options.since),
    untilT: positiveInt(options.until),
    fromDate: options.from,
    toDate: options.to,
    pockets: options.pockets,
    maxTokens: options['max-tokens'] !== undefined ? options['max-tokens'] : mode.profile.maxTokens,
  });
  if (options.json) { emitJson(result); return; }
  process.stdout.write('\n' + result.content + '\n');
}

// 3.10：工作区级 Scenario Overlay（分域传播：每个口袋独立编译、叠加、diff，互不传播）
function overlaySpecsFrom(value, fallbackId) {
  if (value === undefined || value === null) return [{ id: fallbackId, mutations: [] }];
  if (Array.isArray(value)) {
    if (value.length === 0) return [{ id: fallbackId, mutations: [] }];
    if (value.every((entry) => entry && typeof entry === 'object' && typeof entry.op === 'string')) {
      return [{ id: fallbackId, mutations: value }];
    }
    return value.map((entry, index) => {
      const spec = overlaySpecsFrom(entry, fallbackId + '-' + (index + 1));
      if (spec.length !== 1) throw new Error('workspace overlay pocket entry must be an overlay object or mutation array');
      return spec[0];
    });
  }
  if (typeof value === 'object') {
    if (Array.isArray(value.mutations)) return [value];
    if (typeof value.op === 'string') return [{ id: value.id || fallbackId, mutations: [value] }];
  }
  throw new Error('workspace overlay pocket entry must be an overlay object or mutation array');
}

function parseEndpointSpec(raw, pocketNames) {
  const text = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!text) throw new Error('workspace overlay relation endpoints must be non-empty strings');
  const colon = text.indexOf(':');
  if (colon > 0 && pocketNames.has(text.slice(0, colon))) {
    return { pocket: text.slice(0, colon), nodeId: text.slice(colon + 1) };
  }
  return { pocket: null, nodeId: text };
}

/**
 * scenario --task "..." --mutate <overlay.json> [--mutate ...] [--json]（Yuan 工作区）
 * - 普通 overlay：对每个口袋分别原样施加（分域，互不传播）；
 * - workspace-overlay/v1：{ pockets: { api: overlay|overlay[]|mutations, web: ... }, relations: [{from,to,status}] }
 *   可对不同口袋施加不同变异，并以 stale/retracted 模拟跨口袋关系（只读，不写关系源/账本）。
 */
function cmdScenarioWorkspace(options) {
  const root = workspaceRootFor(options);
  const task = options.task;
  if (!task || task === true) { fail(options, 'scenario needs --task "..."'); return; }
  const mutations = Array.isArray(options.mutate)
    ? options.mutate
    : (options.mutate && options.mutate !== true ? [String(options.mutate)] : []);
  if (mutations.length === 0) { fail(options, 'scenario needs --mutate <overlay.json>'); return; }
  let listed = listPockets(root).pockets.filter((pocket) => pocket.ok);
  if (options.pockets) {
    const wanted = new Set(String(options.pockets).split(',').map((name) => name.trim()).filter(Boolean));
    listed = listed.filter((pocket) => wanted.has(pocket.name));
  }
  const pocketNames = new Set(listed.map((pocket) => pocket.name));
  const parsedFiles = [];
  for (const file of mutations) {
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.resolve(String(file)), 'utf8'));
    } catch (error) {
      fail(options, 'cannot read overlay ' + file + ': ' + error.message);
      return;
    }
    parsedFiles.push({ file, doc });
  }
  let workspaceRelations = [];
  const perPocketOverlays = new Map(listed.map((pocket) => [pocket.name, []]));
  for (const { file, doc } of parsedFiles) {
    const workspaceDoc = doc && typeof doc === 'object' && !Array.isArray(doc) &&
      (doc.schema === 'workspace-overlay/v1' || (doc.pockets && typeof doc.pockets === 'object' && !Array.isArray(doc.pockets)));
    if (!workspaceDoc) {
      for (const pocket of listed) perPocketOverlays.get(pocket.name).push({ kind: 'file', file: path.resolve(String(file)) });
      continue;
    }
    if (doc.relations !== undefined) {
      if (!Array.isArray(doc.relations)) { fail(options, 'workspace overlay relations must be an array'); return; }
      try {
        for (const relation of doc.relations) {
          if (!relation || typeof relation !== 'object' || (relation.status !== 'stale' && relation.status !== 'retracted')) {
            throw new Error('every workspace relation must be {from,to,status:"stale"|"retracted"}');
          }
          workspaceRelations.push({
            id: relation.id || null,
            from: parseEndpointSpec(relation.from, pocketNames),
            to: parseEndpointSpec(relation.to, pocketNames),
            status: relation.status,
            reason: relation.reason || null,
          });
        }
      } catch (error) {
        fail(options, 'INVALID_WORKSPACE_OVERLAY: ' + error.message);
        return;
      }
    }
    const pocketsDoc = doc.pockets && typeof doc.pockets === 'object' && !Array.isArray(doc.pockets) ? doc.pockets : {};
    for (const pocket of listed) {
      let specs;
      try {
        if (Object.prototype.hasOwnProperty.call(pocketsDoc, pocket.name)) {
          specs = overlaySpecsFrom(pocketsDoc[pocket.name], 'ws-' + pocket.name);
        } else if (Object.prototype.hasOwnProperty.call(doc, 'default')) {
          specs = overlaySpecsFrom(doc.default, 'ws-default');
        } else {
          specs = [{ id: 'baseline', mutations: [] }];
        }
      } catch (error) {
        fail(options, 'INVALID_WORKSPACE_OVERLAY: ' + pocket.name + ': ' + error.message);
        return;
      }
      for (const spec of specs) perPocketOverlays.get(pocket.name).push({ kind: 'inline', spec });
    }
  }
  const childProcess = require('child_process');
  const os = require('os');
  const cli = path.join(__dirname, 'quan-pocket.js');
  const snapshotMod = require('../lib/memory-snapshot');
  const merkle = require('../lib/merkle');
  const lifecycle = require('../lib/memory-lifecycle');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cp-yuan-ws-'));
  const fingerprintOf = (pocketDir) => {
    const snapshot = snapshotMod.createSnapshot(pocketDir);
    return {
      graphRoot: merkle.graphRootOf(snapshot.nodeGraph).root,
      snapshotId: snapshot.snapshotId || (snapshot.identity && snapshot.identity.snapshotId) || null,
    };
  };
  let results;
  try {
    results = listed.map((pocket) => {
      const before = fingerprintOf(pocket.pocketDir);
      const entries = perPocketOverlays.get(pocket.name) || [];
      const overlayFiles = [];
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry.kind === 'file') {
          overlayFiles.push(entry.file);
        } else {
          const tempFile = path.join(tempDir, pocket.name + '-' + i + '.json');
          fs.writeFileSync(tempFile, JSON.stringify(Object.assign({ schema: 'scenario-overlay/v1' }, entry.spec)), 'utf8');
          overlayFiles.push(tempFile);
        }
      }
      if (overlayFiles.length === 0) {
        const tempFile = path.join(tempDir, pocket.name + '-baseline.json');
        fs.writeFileSync(tempFile, JSON.stringify({ schema: 'scenario-overlay/v1', id: 'baseline', mutations: [] }), 'utf8');
        overlayFiles.push(tempFile);
      }
      const args = [cli, 'scenario', '--task', String(task), '--json'];
      for (const file of overlayFiles) args.push('--mutate', file);
      args.push('--dir', pocket.projectRoot);
      const spawned = childProcess.spawnSync(process.execPath, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      let parsed = null;
      const stdout = String(spawned.stdout || '').trim();
      if (stdout) {
        try { parsed = JSON.parse(stdout.split('\n').pop()); } catch (_) { parsed = null; }
      }
      if (!parsed) parsed = { ok: false, action: 'scenario-overlay', error: String(spawned.stderr || stdout || 'no output').trim() };
      const after = fingerprintOf(pocket.pocketDir);
      const localRelations = [];
      for (const relation of workspaceRelations) {
        const fromLocal = relation.from.pocket === pocket.name ? relation.from.nodeId : (relation.from.pocket === null ? relation.from.nodeId : null);
        const toLocal = relation.to.pocket === pocket.name ? relation.to.nodeId : (relation.to.pocket === null ? relation.to.nodeId : null);
        if (!fromLocal && !toLocal) continue;
        const fromLabel = (relation.from.pocket ? relation.from.pocket + ':' : '') + relation.from.nodeId;
        const toLabel = (relation.to.pocket ? relation.to.pocket + ':' : '') + relation.to.nodeId;
        localRelations.push({
          status: relation.status,
          from: fromLocal,
          to: toLocal,
          reason: (relation.id ? relation.id + ' ' : '') + fromLabel + ' ↔ ' + toLabel + ' simulated ' + relation.status +
            (relation.reason ? ' · ' + relation.reason : ''),
        });
      }
      let relationDrift = [];
      let relationDriftError = null;
      if (localRelations.length > 0) {
        try {
          const view = lifecycle.buildLifecycleView(pocket.pocketDir, { relations: localRelations });
          relationDrift = (view.items || [])
            .filter((item) => (item.drift || []).some((entry) => entry.code === 'relation-stale'))
            .map((item) => ({
              id: item.id,
              label: item.label,
              status: item.status,
              drift: (item.drift || []).filter((entry) => entry.code === 'relation-stale'),
            }));
        } catch (error) {
          relationDriftError = error.message;
        }
      }
      return {
        pocket: pocket.name,
        ok: parsed.ok === true,
        result: parsed,
        realGraph: {
          rootBefore: before.graphRoot,
          rootAfter: after.graphRoot,
          snapshotBefore: before.snapshotId,
          snapshotAfter: after.snapshotId,
          unchanged: before.graphRoot === after.graphRoot && before.snapshotId === after.snapshotId,
        },
        relationEffects: {
          simulated: localRelations.length,
          drifted: relationDrift,
          ...(relationDriftError ? { error: relationDriftError } : {}),
        },
      };
    });
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) { /* best-effort temp cleanup */ }
  }
  const ok = results.every((entry) => entry.ok && entry.realGraph.unchanged);
  const simulatedRelations = workspaceRelations.map((relation) => ({
    id: relation.id,
    from: (relation.from.pocket ? relation.from.pocket + ':' : '') + relation.from.nodeId,
    to: (relation.to.pocket ? relation.to.pocket + ':' : '') + relation.to.nodeId,
    status: relation.status,
    reason: relation.reason,
  }));
  const payload = {
    ok,
    action: 'scenario-workspace',
    schema: 'workspace-scenario-overlay/v1',
    hypothetical: true,
    readOnly: true,
    domainIsolated: true,
    note: 'Each pocket is compiled, overlaid and diffed independently (分域传播); per-pocket overlays and simulated stale/retracted cross-pocket relations never propagate evidence strength and write nothing.',
    task: String(task),
    relations: simulatedRelations,
    pockets: results,
  };
  if (options.json) { emitJson(payload, ok ? 0 : 1); return; }
  process.stdout.write('\n  ContextPocket Yuan · Scenario Overlay (workspace · hypothetical · read-only)\n');
  process.stdout.write('  task: ' + payload.task + '\n\n');
  for (const relation of simulatedRelations) {
    process.stdout.write('  relation (simulated ' + relation.status + '): ' + relation.from + ' ↔ ' + relation.to + '\n');
  }
  if (simulatedRelations.length > 0) process.stdout.write('\n');
  for (const entry of results) {
    process.stdout.write('  ▸ ' + entry.pocket + (entry.ok ? '' : ' · FAILED') +
      ' · graph root unchanged ' + entry.realGraph.unchanged + '\n');
    if (!entry.ok) {
      process.stdout.write('    ' + (entry.result.error || 'unknown error') + '\n\n');
      continue;
    }
    for (const branch of entry.result.branches || []) {
      const diff = branch.diff;
      const beliefChanges = (branch.beliefDelta && branch.beliefDelta.changes) || [];
      process.stdout.write('    ' + branch.id + ' · capsule-diff +' + diff.added.length + ' −' + diff.removed.length +
        ' ~' + diff.changed.length + ' · hidden constraints ' + diff.constraintChanges.hidden +
        ' · belief changes ' + beliefChanges.length + '\n');
    }
    if (entry.relationEffects && entry.relationEffects.simulated > 0) {
      process.stdout.write('    relation-stale drifts: ' + entry.relationEffects.drifted.length + '\n');
      for (const item of entry.relationEffects.drifted) {
        process.stdout.write('      ' + item.id + ' ' + (item.label || '') + '\n');
      }
    }
    process.stdout.write('\n');
  }
}

function cmdAudit(options) {
  const root = workspaceRootFor(options);
  const result = auditWorkspace(root, {
    sinceT: positiveInt(options.since),
    untilT: positiveInt(options.until),
    fromDate: options.from,
    toDate: options.to,
    pockets: options.pockets,
    drift: !!options.drift,
    conflicts: !!options.conflicts,
    asOf: options['as-of'],
  });
  if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }
  process.stdout.write('\n' + result.content + '\n');
  if (!result.ok) process.exitCode = 1;
}

function cmdReview(options) {
  const root = workspaceRootFor(options);
  let changeSet = null;
  if (options.changeset) {
    changeSet = JSON.parse(fs.readFileSync(path.resolve(String(options.changeset)), 'utf8'));
  }
  const result = reviewWorkspace(root, {
    pocket: options.pocket,
    pockets: options.pockets,
    check: !!options.check,
    diffBase: options['diff-base'],
    changeSet,
    apply: !!options.apply,
    approvedIds: String(options.approve || '').split(',').map((id) => id.trim()).filter(Boolean),
  });
  if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }
  process.stdout.write('\n' + JSON.stringify(result, null, 2) + '\n');
  if (!result.ok) process.exitCode = 1;
}

function cmdDecay(options) {
  const root = workspaceRootFor(options);
  const result = decayWorkspace(root, {
    maxAgeDays: options['max-age-days'],
    keepLast: options['keep-last'],
    minTurns: options['min-turns'],
    pockets: options.pockets,
    today: options.today,
    apply: !!options.apply,
  });
  if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }
  process.stdout.write('\n' + result.content + '\n');
  if (!result.ok) process.exitCode = 1;
}

function cmdCapture(options) {
  const root = workspaceRootFor(options);
  const file = options.action || (options.positional || [])[0];
  const result = captureWorkspace(root, {
    file,
    pr: options.pr,
    run: options.run,
    repo: options.repo,
    pocket: options.pocket,
    kind: options.kind,
    gist: options.gist,
    tags: options.tags,
    url: options.url,
    when: options.when,
    apply: !!options.apply,
  });
  if (options.json) { emitJson(result); return; }

  process.stdout.write('\n  Capture (' + result.mode + ') · ' + result.workspace + '\n');
  process.stdout.write('    Pocket: ' + result.pocket.name + ' · kind: ' + result.kind
    + ' · tags: ' + result.tags.join(', ') + '\n');
  process.stdout.write('    ' + (result.captured ? '✅ T' + result.tId + ' · ' : '') + result.gist + '\n');
  for (const line of result.action) process.stdout.write('      - ' + line + '\n');
  for (const warning of result.warnings) {
    process.stdout.write('    ⚠️ ' + warning.label + ' (' + warning.masked + ')\n');
  }
  if (result.when) process.stdout.write('    ' + result.when + '\n');
  if (!result.captured) process.stdout.write('    (run with --apply to write)\n');
  process.stdout.write('\n');
}

function cmdForget(options) {
  const root = workspaceRootFor(options);
  const result = forgetWorkspace(root, {
    beforeT: options.before,
    beforeDate: options['before-date'],
    keepLast: options['keep-last'],
    pockets: options.pockets,
    apply: !!options.apply,
  });
  if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }

  process.stdout.write('\n  Workspace forget (' + result.mode + ') · ' + result.workspace + '\n');
  for (const pocket of result.pockets) {
    if (!pocket.ok) {
      process.stdout.write('    ❌ ' + pocket.name + ': ' + pocket.error + '\n');
      continue;
    }
    if (pocket.plannedArchived === 0) {
      process.stdout.write('    ↳ ' + pocket.name + ': nothing to archive (' + pocket.reason + ')\n');
      continue;
    }
    const ids = pocket.archivedIds;
    const range = ids.length === 1 ? 'T' + ids[0] : 'T' + ids[0] + '–T' + ids[ids.length - 1];
    const keptRange = pocket.kept > 0 ? pocket.kept + ' kept' : 'none kept';
    process.stdout.write('    ' + (pocket.applied ? '✅ ' : '') + pocket.name + ': '
      + range + ' → log-archive.md · ' + pocket.plannedArchived + ' turn(s) · ' + keptRange + '\n');
  }
  process.stdout.write('    Total: ' + result.totals.plannedArchived + ' planned · '
    + result.totals.archived + ' archived · ' + result.totals.failed + ' failed'
    + (result.mode === 'plan' ? ' (run with --apply to write)' : '') + '\n\n');
  if (!result.ok) process.exitCode = 1;
}

function printConsolidatePocket(pocket) {
  const counts = [
    pocket.adrs.duplicates + ' ADR',
    pocket.requirements.duplicates + ' req',
    pocket.preferences.duplicates.length + ' pref line(s)',
    pocket.preferences.conflicts.length + ' pref conflict(s)',
  ];
  process.stdout.write('    ' + pocket.name + ': ' + counts.join(' · ') + '\n');
  for (const group of pocket.adrs.groups) {
    const others = group.items.filter((item) => item.id !== group.keep).map((item) => 'ADR-' + item.id);
    process.stdout.write('      ↳ keep ADR-' + group.keep + ' ← ' + others.join(', ')
      + (group.conflict ? ' · conflicting decisions' : ' · same title/decision') + ' (manual)\n');
  }
  for (const group of pocket.requirements.groups) {
    const others = group.items.filter((item) => item.id !== group.keep).map((item) => 'R' + item.id);
    process.stdout.write('      ↳ keep R' + group.keep + ' ← ' + others.join(', ') + ' (manual)\n');
  }
  for (const duplicate of pocket.preferences.duplicates) {
    process.stdout.write('      ↳ pref line ' + duplicate.line + ' duplicates line '
      + duplicate.keepLine + (pocket.preferences.applied ? ' (removed)' : ' (safe)') + '\n');
  }
  for (const conflict of pocket.preferences.conflicts) {
    process.stdout.write('      ↳ pref conflict "' + conflict.key + '": lines '
      + conflict.lines.map((line) => line.line).join(', ') + ' (manual)\n');
  }
}

function printConsolidateCross(cross) {
  const adrs = cross.adrs.groups;
  const requirements = cross.requirements.groups;
  const preferences = cross.preferences.duplicates.concat(cross.preferences.conflicts);
  if (adrs.length === 0 && requirements.length === 0 && preferences.length === 0) return;

  process.stdout.write('    Cross-pocket (manual)\n');
  for (const group of adrs) {
    const items = group.items.map((item) => item.pocket + ' ' + item.id).join(', ');
    process.stdout.write('      ↳ ADR "' + group.key + '": ' + items
      + (group.conflict ? ' · conflicting decisions' : '') + '\n');
  }
  for (const group of requirements) {
    const items = group.items.map((item) => item.pocket + ' ' + item.id).join(', ');
    process.stdout.write('      ↳ req "' + group.key + '": ' + items
      + (group.conflict ? ' · status differs' : '') + '\n');
  }
  for (const group of cross.preferences.duplicates) {
    const items = group.items.map((item) => item.pocket + ' L' + item.line).join(', ');
    process.stdout.write('      ↳ pref "' + group.key + '": ' + items + ' · same value\n');
  }
  for (const group of cross.preferences.conflicts) {
    const items = group.items.map((item) => item.pocket + ' L' + item.line).join(', ');
    process.stdout.write('      ↳ pref conflict "' + group.key + '": ' + items + '\n');
  }
}

function cmdConsolidate(options) {
  const root = workspaceRootFor(options);
  const result = consolidateWorkspace(root, {
    pockets: options.pockets,
    apply: !!options.apply,
  });
  if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }

  process.stdout.write('\n  Workspace consolidate (' + result.mode + ') · ' + result.workspace + '\n');
  for (const pocket of result.pockets) {
    if (!pocket.ok) {
      process.stdout.write('    ❌ ' + pocket.name + ': ' + pocket.error + '\n');
      continue;
    }
    printConsolidatePocket(pocket);
  }
  printConsolidateCross(result.crossPocket);
  const totals = result.totals;
  const crossGroups = totals.crossPocketAdrGroups + totals.crossPocketRequirementGroups
    + totals.crossPocketPreferenceDuplicates + totals.crossPocketPreferenceConflicts;
  process.stdout.write('    Total: ' + totals.duplicateAdrs + ' ADR duplicate(s) · '
    + totals.duplicateRequirements + ' requirement duplicate(s) · '
    + totals.preferenceDuplicates + ' pref duplicate(s) · '
    + totals.preferenceConflicts + ' pref conflict(s) · '
    + totals.removedPreferences + ' removed · '
    + crossGroups + ' cross-pocket group(s)'
    + (result.mode === 'plan' ? ' (run with --apply to remove exact preference duplicates)' : '') + '\n\n');
  if (!result.ok) process.exitCode = 1;
}

function cmdMerge(options) {
  const root = workspaceRootFor(options);
  const positional = options.positional || [];
  const source = options.action || positional[0];
  const rest = options.action ? positional : positional.slice(1);
  const target = options.into || rest[0];

  const result = mergeWorkspace(root, source, target, {
    apply: !!options.apply,
    includeArchive: !!options['include-archive'],
  });
  if (options.json) { emitJson(result, result.ok ? 0 : 1); return; }

  process.stdout.write('\n  Workspace merge (' + result.mode + ') · ' + result.workspace + '\n');
  process.stdout.write('    ' + result.source.name + ' → ' + result.target.name + '\n');
  if (!result.ok) {
    process.stdout.write('    ❌ ' + (result.merge.error || 'merge failed') + '\n\n');
    process.exitCode = 1;
    return;
  }

  const merge = result.merge;
  if (merge.alreadyMerged) {
    process.stdout.write('    ↳ already merged (no new turns or records)\n\n');
    return;
  }
  process.stdout.write('    Turns: +' + merge.turns.added + ' · ' + merge.turns.duplicates
    + ' duplicate(s) · +' + merge.turns.fixesAdded + ' fix(es)\n');
  process.stdout.write('    Docs: +' + merge.docs.adrsAdded + ' ADR · +' + merge.docs.reqsAdded + ' req · +'
    + merge.docs.absoluteAdded + ' 🔒 · +' + merge.docs.prefsAdded + ' pref'
    + (merge.docs.reqStatusConflicts.length ? ' · ' + merge.docs.reqStatusConflicts.length + ' status conflict' : '')
    + (merge.docs.prefConflicts.length ? ' · ' + merge.docs.prefConflicts.length + ' pref conflict' : '') + '\n');
  if (merge.attachments.copied.length > 0 || merge.attachments.conflicts.length > 0 || merge.attachments.missing.length > 0) {
    process.stdout.write('    Attachments: ' + merge.attachments.copied.length + ' copied · '
      + merge.attachments.conflicts.length + ' conflict · ' + merge.attachments.missing.length + ' missing\n');
  }
  if (merge.reportPath) process.stdout.write('    Report: ' + merge.reportPath + '\n');
  if (result.mode === 'plan') process.stdout.write('    (dry run — run with --apply to write)\n');
  process.stdout.write('\n');
}

function workspaceDirArgs(args) {
  const result = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') {
      result.push(...args.slice(i));
      break;
    }
    if (args[i] === '--workspace-dir') {
      i += 1;
      continue;
    }
    if (args[i].startsWith('--workspace-dir=')) continue;
    result.push(args[i]);
  }
  return result;
}

function cmdPocket(name, options) {
  const workspaceOptions = options['workspace-dir']
    ? { dir: options['workspace-dir'] }
    : options;
  const root = workspaceRootFor(workspaceOptions);
  const forwarded = workspaceDirArgs(process.argv.slice(4));
  const result = runQuanCli(root, name, forwarded);
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.code !== 0) process.exitCode = result.code;
}

function frameArgs(args) {
  const result = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') {
      result.push(...args.slice(i));
      break;
    }
    if (args[i] === '--workspace-dir' || args[i] === '--pocket' || args[i] === '--dir') {
      i += 1;
      continue;
    }
    if (args[i].startsWith('--workspace-dir=') || args[i].startsWith('--pocket=') || args[i].startsWith('--dir=')) continue;
    result.push(args[i]);
  }
  return result;
}

function pocketNameFor(root, requested, command) {
  const manifest = readManifest(root);
  const name = String(requested || '').trim();
  if (name) {
    if (!manifest.pockets.some((pocket) => pocket.name === name)) {
      throw new Error('Pocket not found in workspace: ' + name);
    }
    return name;
  }
  if (manifest.pockets.length === 1) return manifest.pockets[0].name;
  throw new Error(command + ' needs --pocket <name> (workspace has '
    + manifest.pockets.length + ' pockets: '
    + manifest.pockets.map((pocket) => pocket.name).join(', ') + ')');
}

function cmdPocketFrame(options) {
  const workspaceOptions = options['workspace-dir']
    ? { dir: options['workspace-dir'] }
    : options;
  const root = workspaceRootFor(workspaceOptions);
  const pocket = pocketNameFor(root, options.pocket, 'frame');
  const forwarded = frameArgs(process.argv.slice(3));
  const result = runQuanCli(root, pocket, ['frame'].concat(forwarded));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.code !== 0) process.exitCode = result.code;
}

function cmdPocketSession(options) {
  const workspaceOptions = options['workspace-dir']
    ? { dir: options['workspace-dir'] }
    : options;
  const root = workspaceRootFor(workspaceOptions);
  const pocket = pocketNameFor(root, options.pocket, 'session');
  const forwarded = frameArgs(process.argv.slice(3));
  const result = runQuanCli(root, pocket, ['session'].concat(forwarded));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.code !== 0) process.exitCode = result.code;
}

function cmdPocketAgent(options) {
  const workspaceOptions = options['workspace-dir']
    ? { dir: options['workspace-dir'] }
    : options;
  const root = workspaceRootFor(workspaceOptions);
  const pocket = pocketNameFor(root, options.pocket, 'agent');
  const forwarded = frameArgs(process.argv.slice(3));
  const result = runQuanCli(root, pocket, ['agent'].concat(forwarded));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.code !== 0) process.exitCode = result.code;
}

function main() {
  const args = parseCli(process.argv);
  const command = args.command;
  const options = args.options;
  options.action = args.action;
  options.positional = args.positional;

  try {
    if (command === 'pocket' && args.action) {
      cmdPocket(args.action, options);
      return;
    }
    if (options.version || options.v || command === 'version') { printVersion(options); return; }
    if (options.help || options.h || command === 'help' || command === null) {
      const helpTarget = command === 'help' ? args.action : command;
      const helpText = helpTarget ? commandHelp(helpTarget) : null;
      if (helpText) {
        if (options.json) emitJson({ ok: true, command: helpTarget, text: helpText });
        else process.stdout.write(helpText + '\n');
        return;
      }
      if (command === 'help' && helpTarget) {
        fail(options, 'No help for command "' + helpTarget
          + '". Run "context-pocket-yuan help" for available commands.');
        return;
      }
      printHelp(options);
      return;
    }
    if (command === 'frame') { cmdPocketFrame(options); return; }
    if (command === 'session') { cmdPocketSession(options); return; }
    if (command === 'agent') { cmdPocketAgent(options); return; }
    if (command === 'workspace') { cmdWorkspace(options); return; }
    if (command === 'map') { cmdMap(options); return; }
    if (command === 'context') { cmdContext(options); return; }
    if (command === 'recap') { cmdRecap(options); return; }
    if (command === 'audit') { cmdAudit(options); return; }
    if (command === 'scenario') { cmdScenarioWorkspace(options); return; }
    if (command === 'review') { cmdReview(options); return; }
    if (command === 'decay') { cmdDecay(options); return; }
    if (command === 'forget') { cmdForget(options); return; }
    if (command === 'consolidate') { cmdConsolidate(options); return; }
    if (command === 'merge') { cmdMerge(options); return; }
    if (command === 'capture') { cmdCapture(options); return; }
    fail(options, 'Unknown command: ' + command);
  } catch (e) {
    fail(options, e.message);
  }
}

main();
