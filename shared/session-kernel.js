'use strict';

/**
 * ContextPocket 4.0 M2 — checkpoint, resume and continuity orchestration.
 * Task events remain the source of truth; capsules and frames are derived artifacts.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { canonicalJson, createSnapshot } = require('./memory-snapshot');
const taskState = require('./task-state');
const continuity = require('./continuity');
const sessionCapsule = require('./session-capsule');
const contextCompiler = require('./context-compiler');
const contextFrame = require('./context-frame');
const contextProfile = require('./model-profile');
const ledgerBundle = require('./ledger-bundle');
const { parseLogAll } = require('./parser');

function sessionError(code, message) {
  const error = new Error(code + ': ' + message);
  error.code = code;
  return error;
}

function sha256(value) {
  return 'sha256:' + crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

function sessionsDir(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'sessions');
}

function framesDir(pocketDir) {
  return path.join(pocketDir, '.contextpocket', 'frames');
}

function capsulePath(pocketDir, taskId) {
  return path.join(sessionsDir(pocketDir), taskId + '.ctxsession.md');
}

function framePath(pocketDir, frameId) {
  return path.join(framesDir(pocketDir), frameId + '.json');
}

function readCapsule(pocketDir, from, taskId) {
  let file;
  if (from && fs.existsSync(path.resolve(from)) && fs.statSync(path.resolve(from)).isFile()) {
    file = path.resolve(from);
  } else {
    let id = taskId || (/^task_[0-9a-f]{12}$/.test(String(from || '')) ? from : null);
    if (!id && from) {
      throw sessionError('SESSION_CAPSULE_NOT_FOUND', 'session capsule not found: ' + path.resolve(from));
    }
    if (!id) id = taskState.deriveTaskState(pocketDir, null, { projectDir: path.dirname(pocketDir) }).taskId;
    file = capsulePath(pocketDir, id);
  }
  if (!fs.existsSync(file)) throw sessionError('SESSION_CAPSULE_NOT_FOUND', 'session capsule not found: ' + file);
  const markdown = fs.readFileSync(file, 'utf8');
  return { file, markdown, capsule: sessionCapsule.parseSessionCapsule(markdown) };
}

function loadProfile(input) {
  if (typeof input === 'string' && input !== 'default' && !fs.existsSync(input)) {
    const absolute = path.resolve(input);
    if (fs.existsSync(absolute)) input = absolute;
  }
  return contextProfile.loadProfile(input || 'default');
}

function writeFrameArtifact(pocketDir, compiled, taskEvidence = null) {
  const dir = framesDir(pocketDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = framePath(pocketDir, compiled.frame.frameId);
  const artifact = {
    schema: 'frame-artifact/v1',
    verdict: compiled.verdict,
    code: compiled.code,
    taskId: compiled.taskId,
    queryDigest: compiled.queryDigest,
    profile: compiled.profile,
    snapshot: compiled.snapshot,
    backend: compiled.backend,
    frame: compiled.frame,
    certificate: compiled.certificate,
    cir: compiled.cir,
    layout: compiled.layout,
    diagnostics: compiled.diagnostics,
    contextDigest: compiled.contextDigest,
    taskEvidence,
  };
  fs.writeFileSync(file, JSON.stringify(artifact, null, 2) + '\n', 'utf8');
  ledgerBundle.appendFrameEntry(pocketDir, {
    frameId: compiled.frame.frameId,
    taskId: compiled.taskId || null,
    contextDigest: compiled.contextDigest || null,
    verdict: compiled.verdict || null,
    code: compiled.code || null,
    profileId: compiled.profile && (compiled.profile.id || compiled.profile.profileId) || null,
    pages: Array.isArray(compiled.frame && compiled.frame.pages) ? compiled.frame.pages.length : 0,
    coverage: compiled.certificate && compiled.certificate.coverage ? compiled.certificate.coverage : null,
  });
  return file;
}

function readFrameArtifact(pocketDir, frameId) {
  const file = framePath(pocketDir, frameId);
  if (!fs.existsSync(file)) throw sessionError('FRAME_NOT_FOUND', 'saved frame not found: ' + frameId);
  const artifact = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!artifact.frame || artifact.frame.frameId !== frameId) {
    throw sessionError('FRAME_ARTIFACT_INVALID', 'saved frame identity does not match its path');
  }
  return artifact;
}

function saveCapsule(pocketDir, capsule, outputPath) {
  const file = outputPath ? path.resolve(outputPath) : capsulePath(pocketDir, capsule.taskId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, sessionCapsule.renderSessionCapsule(capsule), 'utf8');
  return file;
}

function taskStateFor(pocketDir, taskId, projectDir, snapshot) {
  return taskState.deriveTaskState(pocketDir, taskId, { projectDir, snapshot });
}

function taskEvidenceFor(pocketDir, state) {
  const blocks = parseLogAll(pocketDir).blocks || [];
  const event = blocks.find((block) => block.taskMeta
    && block.taskMeta.taskId === state.taskId
    && taskState.shortEventId(block.eventId) === state.snapshot.cursor);
  if (!event) throw sessionError('TASK_CHAIN_INVALID', 'task snapshot cursor is not present in the event log');
  return {
    taskId: state.taskId,
    checkpointId: state.lifecycle.checkpointId,
    cursor: state.snapshot.cursor,
    taskTId: event.id,
    eventId: event.eventId,
    sourceSnapshotHash: state.snapshot.sourceSnapshotHash,
    taskState: state,
  };
}

function checkpoint(pocketDir, options = {}) {
  const projectDir = options.projectDir || path.dirname(pocketDir);
  const profile = loadProfile(options.profile);
  let selectedTaskId = options.taskId || null;
  let opened = null;
  if (!selectedTaskId && options.goal && options.record === true) {
    opened = taskState.createTask(pocketDir, {
      goal: options.goal,
      actor: options.actor,
      user: options.user,
      action: options.action,
    });
    selectedTaskId = opened.taskId;
  }
  if (!selectedTaskId && options.goal) {
    return {
      ok: true,
      action: 'checkpoint',
      recorded: false,
      wouldOpenTask: true,
      goal: String(options.goal).trim(),
      profileId: profile.id,
      requiresRecord: true,
    };
  }
  const current = taskStateFor(pocketDir, selectedTaskId, projectDir);
  if (current.lifecycle.state === 'checkpointed') {
    const saved = options.out ? path.resolve(options.out) : capsulePath(pocketDir, current.taskId);
    if (fs.existsSync(saved)) {
      const existing = sessionCapsule.parseSessionCapsule(fs.readFileSync(saved, 'utf8'));
      if (existing.sourceSnapshotHash === current.snapshot.sourceSnapshotHash
        && existing.checkpointId === current.lifecycle.checkpointId
        && existing.profileId === profile.id) {
        return {
          ok: true,
          action: 'checkpoint',
          recorded: false,
          idempotent: true,
          taskId: current.taskId,
          checkpointId: current.lifecycle.checkpointId,
          capsulePath: saved,
          taskState: current,
        };
      }
    }
    throw sessionError('TASK_STATE_TRANSITION', 'task is already checkpointed; resume it before creating another checkpoint');
  }
  if (current.lifecycle.state !== 'running') {
    throw sessionError('TASK_STATE_TRANSITION', 'checkpoint requires a running task');
  }
  const questions = continuity.deriveControlQuestions(current);
  const capsuleHash = sha256(canonicalJson({
    taskState: current,
    questions,
    frameId: null,
    profileId: profile.id,
  }));
  const checkpointId = taskState.checkpointIdFor({
    taskId: current.taskId,
    cursor: current.snapshot.cursor,
    sourceSnapshotHash: current.snapshot.sourceSnapshotHash,
    profileId: profile.id,
    capsuleHash,
  });
  if (options.record !== true) {
    return {
      ok: true,
      action: 'checkpoint',
      recorded: false,
      wouldRecord: true,
      taskId: current.taskId,
      checkpointId,
      cursor: current.snapshot.cursor,
      sourceSnapshotHash: current.snapshot.sourceSnapshotHash,
      profileId: profile.id,
      questions,
    };
  }
  taskState.appendTaskEvent(pocketDir, {
    taskId: current.taskId,
    kind: 'checkpoint',
    actor: options.actor,
    data: {
      checkpointId,
      cursor: current.snapshot.cursor,
      sourceSnapshotHash: current.snapshot.sourceSnapshotHash,
      profileId: profile.id,
      capsuleHash,
      reason: options.reason || null,
      nextActions: Array.isArray(options.nextActions) ? options.nextActions : [],
    },
  });
  const checkpointed = taskStateFor(pocketDir, current.taskId, projectDir);
  const capsule = sessionCapsule.createSessionCapsule({
    taskState: checkpointed,
    profileId: profile.id,
    frameId: null,
    questions: continuity.deriveControlQuestions(checkpointed),
  });
  const savedPath = saveCapsule(pocketDir, capsule, options.out);
  return {
    ok: true,
    action: 'checkpoint',
    recorded: true,
    taskId: checkpointed.taskId,
    checkpointId,
    capsulePath: savedPath,
    taskState: checkpointed,
    capsule,
    openedTask: !!opened,
  };
}

function frameDiff(previousFrame, nextFrame, taskStateDoc) {
  const previousPages = new Set((previousFrame && previousFrame.pages || []).map((page) => page.pageId));
  const nextPages = new Set((nextFrame.pages || []).map((page) => page.pageId));
  const pinned = new Set((taskStateDoc.obligations || []).filter((item) => item.pinned).map((item) => item.id));
  const nextPinned = new Set((nextFrame.obligations || []).filter((item) => item.priority === 'P0').map((item) => item.id));
  const pinnedLost = [...pinned].filter((id) => !nextPinned.has(id));
  const pinnedMissing = [...pinned].filter((id) => !nextPinned.has(id));
  if (pinnedLost.length > 0) throw sessionError('PINNED_LOST', 'recompiled frame dropped pinned obligation(s): ' + pinnedLost.join(', '));
  return {
    added: [...nextPages].filter((id) => !previousPages.has(id)).sort(),
    removed: [...previousPages].filter((id) => !nextPages.has(id)).sort(),
    pinned: { total: pinned.size, preserved: pinned.size - pinnedMissing.length, lost: pinnedMissing },
    omissions: nextFrame.omissions || [],
  };
}

function compileForTask(pocketDir, taskStateDoc, profile, projectDir) {
  const compiled = contextCompiler.compile(pocketDir, taskStateDoc.goal.text, {
    projectDir,
    profile,
    taskId: taskStateDoc.taskId,
    taskState: taskStateDoc,
    backend: 'frame',
    layout: true,
    cache: false,
  });
  if (compiled.verdict === 'STOP') {
    throw sessionError(compiled.code || 'SESSION_RESUME_STOP', 'frame compilation stopped: ' + (compiled.code || 'unknown reason'));
  }
  return compiled;
}

function resume(pocketDir, options = {}) {
  const projectDir = options.projectDir || path.dirname(pocketDir);
  const loaded = readCapsule(pocketDir, options.from, options.taskId);
  const capsule = loaded.capsule;
  const state = taskStateFor(pocketDir, capsule.taskId, projectDir);
  const profile = loadProfile(options.profile || capsule.profileId);
  const actor = String(options.actor || 'human');
  const resumeKey = sha256(canonicalJson({
    taskId: capsule.taskId,
    checkpointId: capsule.checkpointId,
    actor,
    profileId: profile.id,
  }));
  const events = (parseLogAll(pocketDir).blocks || [])
    .filter((block) => block.taskMeta && block.taskMeta.taskId === capsule.taskId);
  const priorResume = events.find((block) => block.taskMeta.kind === 'resume'
    && block.taskMeta.data && block.taskMeta.data.resumeKey === resumeKey);
  const idempotent = !!priorResume && state.lifecycle.state === 'running';
  if (!idempotent && state.lifecycle.state !== 'checkpointed') {
    throw sessionError('TASK_STATE_TRANSITION', 'resume requires a checkpointed task (or the same recorded resume operation)');
  }
  if (!idempotent) {
    const verification = sessionCapsule.verifySessionCapsule(capsule, { taskState: state });
    if (!verification.ok) throw sessionError(verification.code, (verification.errors || []).join('; '));
    if (state.lifecycle.checkpointId !== capsule.checkpointId) {
      throw sessionError('STALE_SESSION', 'capsule checkpoint is not the latest task checkpoint');
    }
  }
  const previousFrame = capsule.frameId ? readFrameArtifact(pocketDir, capsule.frameId).frame : null;
  const compiled = compileForTask(pocketDir, state, profile, projectDir);
  const changes = frameDiff(previousFrame, compiled.frame, state);
  let finalState = state;
  let finalCompile = compiled;
  let resumeEvent = priorResume;
  if (options.record === true && !priorResume) {
    const appended = taskState.appendTaskEvent(pocketDir, {
      taskId: capsule.taskId,
      kind: 'resume',
      actor,
      data: {
        resumeOf: capsule.checkpointId,
        profileId: profile.id,
        resumeKey,
      },
    });
    resumeEvent = appended;
    finalState = taskStateFor(pocketDir, capsule.taskId, projectDir);
    finalCompile = compileForTask(pocketDir, finalState, profile, projectDir);
    frameDiff(previousFrame, finalCompile.frame, finalState);
    writeFrameArtifact(pocketDir, finalCompile, taskEvidenceFor(pocketDir, finalState));
    const updatedCapsule = sessionCapsule.createSessionCapsule({
      taskState: finalState,
      checkpointId: capsule.checkpointId,
      profileId: profile.id,
      frameId: finalCompile.frame.frameId,
      questions: continuity.deriveControlQuestions(finalState),
    });
    saveCapsule(pocketDir, updatedCapsule, loaded.file);
  }
  return {
    ok: true,
    action: 'resume',
    recorded: options.record === true,
    idempotent,
    taskId: capsule.taskId,
    checkpointId: capsule.checkpointId,
    profileId: profile.id,
    frame: finalCompile.frame,
    verdict: finalCompile.verdict,
    code: finalCompile.code,
    diff: frameDiff(previousFrame, finalCompile.frame, finalState),
    questions: continuity.deriveControlQuestions(finalState),
    taskState: finalState,
    resumeEvent: resumeEvent ? {
      eventId: resumeEvent.eventId || (resumeEvent.taskMeta && resumeEvent.eventId),
      tId: resumeEvent.tId || resumeEvent.id,
    } : null,
  };
}

function parseAnswers(input) {
  if (Array.isArray(input)) return input;
  if (typeof input !== 'string' || !input) {
    throw sessionError('ANSWERS_REQUIRED', 'provide an answers array or a JSON file path');
  }
  let text = input;
  const file = path.resolve(input);
  if (fs.existsSync(file)) text = fs.readFileSync(file, 'utf8');
  let answers;
  try {
    answers = JSON.parse(text);
  } catch (error) {
    throw sessionError('ANSWERS_INVALID', 'answers must be a JSON array or a path to one');
  }
  if (!Array.isArray(answers)) throw sessionError('ANSWERS_INVALID', 'answers JSON must be an array');
  return answers;
}

function continuityCheck(pocketDir, options = {}) {
  const projectDir = options.projectDir || path.dirname(pocketDir);
  const loaded = readCapsule(pocketDir, options.from, options.taskId);
  const capsule = loaded.capsule;
  const state = taskStateFor(pocketDir, capsule.taskId, projectDir);
  const current = sessionCapsule.verifySessionCapsule(capsule, { taskState: state });
  if (!current.ok) throw sessionError(current.code, (current.errors || []).join('; '));
  const questions = continuity.deriveControlQuestions(state);
  if (options.answers === undefined || options.answers === null) {
    return {
      ok: true,
      action: 'continuity',
      status: 'pending',
      taskId: state.taskId,
      checkpointId: capsule.checkpointId,
      questions,
    };
  }
  const profile = loadProfile(options.profile || capsule.profileId);
  const compiled = compileForTask(pocketDir, state, profile, projectDir);
  const model = options.model || {
    name: options.modelName,
    adapter: options.adapter,
    callId: options.callId,
  };
  const certificateProfile = {
    id: profile.id,
    contextWindow: profile.contextTokens,
    tokenizer: 'est-v1',
    profileDigest: contextProfile.profileDigest(profile),
  };
  const certificate = continuity.createContinuityCertificate({
    taskState: state,
    frame: compiled.frame,
    profile: certificateProfile,
    model,
    questions,
    answers: parseAnswers(options.answers),
    issuedAt: options.issuedAt,
    issuer: options.issuer,
    semanticReview: options.semanticReview,
  });
  const verified = continuity.verifyContinuityCertificate(certificate, {
    taskState: state,
    frame: compiled.frame,
    profile,
    model: certificate.model,
  });
  let capsulePathSaved = null;
  if (options.record === true) {
    writeFrameArtifact(pocketDir, compiled, taskEvidenceFor(pocketDir, state));
    const updated = sessionCapsule.createSessionCapsule({
      taskState: state,
      checkpointId: capsule.checkpointId,
      profileId: profile.id,
      frameId: compiled.frame.frameId,
      questions,
      certificate,
    });
    capsulePathSaved = saveCapsule(pocketDir, updated, loaded.file);
  }
  return {
    ok: verified.ok,
    action: 'continuity',
    status: verified.ok ? 'pass' : 'fail',
    code: verified.code,
    taskId: state.taskId,
    checkpointId: capsule.checkpointId,
    frameId: compiled.frame.frameId,
    certificate,
    capsulePath: capsulePathSaved,
  };
}

function subjectAnchor(subject) {
  const value = String(subject || '').trim();
  if (!value) throw sessionError('SUBJECT_REQUIRED', 'provide an anchor or subject identifier');
  if (/^redline:[A-Za-z0-9._-]+$/.test(value)) return 'req:' + value.slice(8);
  if (/^decision:[A-Za-z0-9._-]+$/.test(value)) return 'adr:' + value.slice(9);
  return value;
}

function taskStateAnchors(state) {
  const anchors = new Set();
  if (state.goal && state.goal.anchor) anchors.add(state.goal.anchor);
  for (const field of ['acceptance', 'obligations', 'decisions', 'openQuestions', 'attempts',
    'artifacts', 'filesInPlay', 'nextActions', 'gaps']) {
    for (const item of state[field] || []) {
      if (item.anchor) anchors.add(item.anchor);
      if (item.path && item.sha256) anchors.add('file:' + item.path + '@' + item.sha256);
    }
  }
  return anchors;
}

function epistemic(pocketDir, options = {}) {
  const projectDir = options.projectDir || path.dirname(pocketDir);
  const atValue = String(options.at || '').trim();
  const atMatch = atValue.match(/^T?([1-9]\d*)$/i);
  if (!atMatch) throw sessionError('EPISTEMIC_TIME_REQUIRED', '--at must identify a T-block number');
  const at = Number(atMatch[1]);
  const subject = subjectAnchor(options.subject);
  const selected = options.taskId
    ? taskStateFor(pocketDir, options.taskId, projectDir)
    : taskStateFor(pocketDir, null, projectDir);
  const blocks = parseLogAll(pocketDir).blocks || [];
  const taskEvents = blocks.filter((block) => block.taskMeta && block.taskMeta.taskId === selected.taskId)
    .sort((a, b) => a.id - b.id);
  for (let index = 1; index < taskEvents.length; index++) {
    const previous = taskEvents[index - 1];
    const current = taskEvents[index];
    if (current.parentEventId !== previous.eventId) {
      throw sessionError('TASK_CHAIN_INVALID', 'task event chain is broken at T' + current.id);
    }
  }
  const dir = framesDir(pocketDir);
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort() : [];
  const candidates = [];
  for (const name of files) {
    let artifact;
    try {
      artifact = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch (error) {
      throw sessionError('FRAME_ARTIFACT_INVALID', 'cannot parse saved frame artifact: ' + name);
    }
    const evidence = artifact && artifact.taskEvidence;
    if (!evidence || evidence.taskId !== selected.taskId) continue;
    const frameErrors = contextFrame.validateFrame(artifact.frame);
    const evidenceState = evidence.taskState;
    const event = taskEvents.find((block) => block.eventId === evidence.eventId);
    const stateErrors = taskState.validateTaskState(evidenceState);
    if (frameErrors.length > 0
      || stateErrors.length > 0
      || !event
      || event.id !== evidence.taskTId
      || taskState.shortEventId(event.eventId) !== evidence.cursor
      || evidenceState.taskId !== selected.taskId
      || evidenceState.snapshot.cursor !== evidence.cursor
      || evidenceState.snapshot.sourceSnapshotHash !== evidence.sourceSnapshotHash
      || evidenceState.lifecycle.checkpointId !== evidence.checkpointId
      || artifact.frame.taskId !== selected.taskId
      || artifact.frame.snapshot.sourceSnapshotHash !== evidence.sourceSnapshotHash) {
      throw sessionError('EPISTEMIC_EVIDENCE_INVALID', 'saved frame evidence does not match the task event chain: ' + name);
    }
    if (evidence.taskTId <= at) candidates.push({ artifact, evidence });
  }
  candidates.sort((a, b) => b.evidence.taskTId - a.evidence.taskTId);
  const selectedEvidence = candidates[0];
  if (!selectedEvidence) {
    return {
      ok: true,
      action: 'epistemic',
      status: 'unknown',
      taskId: selected.taskId,
      at: 'T' + at,
      subject,
      reason: 'NO_RECORDED_FRAME',
    };
  }
  const { artifact, evidence } = selectedEvidence;
  const knownAnchors = taskStateAnchors(evidence.taskState);
  const exposedAnchors = new Set(artifact.frame.exposed.anchors);
  const result = {
    ok: true,
    action: 'epistemic',
    taskId: selected.taskId,
    at: 'T' + at,
    subject,
    frameId: artifact.frame.frameId,
    frameAt: 'T' + evidence.taskTId,
  };
  if (exposedAnchors.has(subject)) {
    const obligationIds = new Set((evidence.taskState.obligations || [])
      .filter((item) => item.anchor === subject).map((item) => item.id));
    let pageIndex = artifact.frame.pages.findIndex((page) => page.anchor === subject
      || page.source === subject
      || (page.obligationIds || []).some((id) => obligationIds.has(id)));
    if (pageIndex === -1) {
      const question = continuity.deriveControlQuestions(evidence.taskState)
        .find((item) => item.expectedAnchors.includes(subject));
      if (question) {
        const pageId = 'pg_session_' + crypto.createHash('sha256')
          .update(question.id, 'utf8').digest('hex').slice(0, 10);
        pageIndex = artifact.frame.pages.findIndex((page) => page.pageId === pageId);
      }
    }
    if (pageIndex === -1) {
      return Object.assign(result, { status: 'unknown', reason: 'EXPOSURE_PAGE_UNRESOLVED' });
    }
    return Object.assign(result, {
      status: 'known@t',
      pageIndex,
      anchors: [subject],
    });
  }
  if (knownAnchors.has(subject)) {
    return Object.assign(result, {
      status: 'not-exposed@t',
      anchors: [subject],
    });
  }
  return Object.assign(result, {
    status: 'unknown',
    reason: 'SUBJECT_NOT_IN_RECORDED_TASK_STATE',
  });
}

function verify(pocketDir, options = {}) {
  const loaded = readCapsule(pocketDir, options.from, options.taskId);
  const projectDir = options.projectDir || path.dirname(pocketDir);
  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir });
  const state = taskStateFor(pocketDir, loaded.capsule.taskId, projectDir, snapshot);
  const result = sessionCapsule.verifySessionCapsule(loaded.capsule, { taskState: state });
  if (!result.ok) return Object.assign({ action: 'verify' }, result);
  let frameVerification = null;
  let certificateVerification = null;
  if (loaded.capsule.frameId) {
    const artifact = readFrameArtifact(pocketDir, loaded.capsule.frameId);
    frameVerification = contextFrame.verifyFrame(artifact.frame, {
      level: 3,
      snapshot,
      certificate: artifact.certificate,
    });
    if (!frameVerification.ok) return { ok: false, action: 'verify', code: frameVerification.code, frameVerification };
  }
  if (loaded.capsule.certificate) {
    if (!loaded.capsule.frameId) {
      return { ok: false, action: 'verify', code: 'FRAME_NOT_FOUND', errors: ['capsule certificate has no bound frame'] };
    }
    const artifact = readFrameArtifact(pocketDir, loaded.capsule.frameId);
    const profile = {
      id: loaded.capsule.certificate.profile.id,
      contextWindow: loaded.capsule.certificate.profile.contextWindow,
      tokenizer: loaded.capsule.certificate.profile.tokenizer,
      profileDigest: artifact.frame.profile.profileDigest,
    };
    certificateVerification = continuity.verifyContinuityCertificate(loaded.capsule.certificate, {
      taskState: state,
      frame: artifact.frame,
      profile,
      model: loaded.capsule.certificate.model,
      checkpointId: loaded.capsule.checkpointId,
    });
    if (!certificateVerification.ok) {
      return { ok: false, action: 'verify', code: certificateVerification.code, certificateVerification };
    }
  }
  return {
    ok: true,
    action: 'verify',
    taskId: loaded.capsule.taskId,
    checkpointId: loaded.capsule.checkpointId,
    capsulePath: loaded.file,
    frameVerification,
    certificateVerification,
  };
}

function preflight(pocketDir, options = {}) {
  const projectDir = options.projectDir || path.dirname(pocketDir);
  const snapshot = options.snapshot || createSnapshot(pocketDir, { projectDir });
  const loaded = readCapsule(pocketDir, options.from, options.taskId);
  const state = taskStateFor(pocketDir, loaded.capsule.taskId, projectDir, snapshot);
  const capsuleCheck = sessionCapsule.verifySessionCapsule(loaded.capsule, { taskState: state });
  const verification = capsuleCheck.ok
    ? verify(pocketDir, { projectDir, taskId: loaded.capsule.taskId, snapshot })
    : { ok: false, code: capsuleCheck.code };
  const pinnedItems = (task) => (task.obligations || [])
    .filter((item) => item.pinned || item.kind === 'hard')
    .map((item) => ({ id: item.id, anchor: item.anchor, text: item.text }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const pinnedBefore = pinnedItems(loaded.capsule.taskState);
  const pinnedAfter = pinnedItems(state);
  const pinnedChanged = canonicalJson(pinnedBefore) !== canonicalJson(pinnedAfter);
  const unacceptedGaps = state.gaps.filter((gap) => !gap.accepted);
  const blockingGaps = unacceptedGaps.filter((gap) => gap.blocking !== false);
  const nonBlockingGaps = unacceptedGaps.filter((gap) => gap.blocking === false);
  const certificateAnswers = loaded.capsule.certificate
    && Array.isArray(loaded.capsule.certificate.answers)
    ? loaded.capsule.certificate.answers : [];
  const answersByQuestion = new Map();
  for (const answer of certificateAnswers) {
    if (!answersByQuestion.has(answer.questionId)) answersByQuestion.set(answer.questionId, []);
    answersByQuestion.get(answer.questionId).push(answer);
  }
  const questions = continuity.deriveControlQuestions(state);
  const unansweredQuestions = questions.filter((question) => {
    const answers = answersByQuestion.get(question.id) || [];
    return answers.length !== 1 || !answers[0].text
      || !Array.isArray(answers[0].citedAnchors) || answers[0].citedAnchors.length === 0;
  }).map((question) => question.id);
  const staleCode = capsuleCheck.ok ? null
    : capsuleCheck.code === 'STALE_SESSION' && pinnedChanged ? 'SESSION_PINNED_STALE'
      : capsuleCheck.code === 'STALE_SESSION' ? 'SESSION_STALE' : capsuleCheck.code;
  const integrityCode = verification.ok ? null : verification.code || 'SESSION_INTEGRITY';
  const integrityVerdict = verification.ok ? null
    : ['CONTINUITY_FAILED', 'CERT_ID_MISMATCH', 'UNSUPPORTED_SCHEMA'].includes(integrityCode) ? 'ASK'
      : integrityCode === 'STALE_SESSION' ? (pinnedChanged ? 'STOP' : 'ASK') : 'STOP';
  const checks = [
    {
      id: 'stale-session',
      ok: capsuleCheck.ok,
      code: staleCode,
      verdict: capsuleCheck.ok ? null : (staleCode === 'SESSION_PINNED_STALE' ? 'STOP' : 'ASK'),
      pinnedChanged,
      pinnedBefore,
      pinnedAfter,
    },
    {
      id: 'unaccepted-blocking-gaps',
      ok: blockingGaps.length === 0,
      code: blockingGaps.length === 0 ? null : 'SESSION_BLOCKING_GAP',
      verdict: blockingGaps.length === 0 ? null : 'STOP',
      items: blockingGaps.map((gap) => gap.id),
    },
    {
      id: 'unaccepted-nonblocking-gaps',
      ok: nonBlockingGaps.length === 0,
      code: nonBlockingGaps.length === 0 ? null : 'SESSION_NONBLOCKING_GAP',
      verdict: nonBlockingGaps.length === 0 ? null : 'ASK',
      items: nonBlockingGaps.map((gap) => gap.id),
    },
    {
      id: 'unanswered-control-questions',
      ok: unansweredQuestions.length === 0,
      code: unansweredQuestions.length === 0 ? null : 'SESSION_CONTROL_QUESTIONS',
      verdict: unansweredQuestions.length === 0 ? null : 'ASK',
      items: unansweredQuestions,
    },
    {
      id: 'session-integrity',
      ok: verification.ok,
      code: integrityCode,
      verdict: integrityVerdict,
    },
  ];
  const failedVerdicts = checks.filter((check) => !check.ok).map((check) => check.verdict);
  const verdict = failedVerdicts.includes('STOP') ? 'STOP' : failedVerdicts.includes('ASK') ? 'ASK' : 'GO';
  return {
    ok: verdict === 'GO',
    action: 'preflight',
    status: verdict === 'GO' ? 'ready' : 'blocked',
    verdict,
    reasonCodes: [...new Set(checks.filter((check) => !check.ok).map((check) => check.code))],
    taskId: state.taskId,
    checkpointId: loaded.capsule.checkpointId,
    checks,
    verification,
  };
}

module.exports = {
  checkpoint,
  resume,
  continuityCheck,
  epistemic,
  verify,
  preflight,
  readCapsule,
  sessionsDir,
  framesDir,
};
