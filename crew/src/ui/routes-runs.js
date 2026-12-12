import path from 'node:path';
import { access, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { parseDocument, stringify } from 'yaml';
import { normalizeAttachmentInputs, safeServeMime } from '../attachments.js';
import { promptContext, resumeRun, runTask, abandonRun, restoreRunStash } from '../engine.js';
import { commitCrewFiles, createInitialCommit, currentBranch, inspectWorktree, mergeBranch, removeWorktree } from '../gitops.js';
import { loadMeetingConfig, parseWorker } from '../meeting-config.js';
import { listMeetings } from '../meeting-log.js';
import { projectPath } from '../paths.js';
import { renderPrompt } from '../prompts.js';
import {
  RECOMMENDED_RELAY_MAX_ROUNDS,
  resolveRecommendedMeetingParticipants,
  resolveRecommendedRelayRoles,
} from '../role-defaults.js';
import { acquireIpcLock, atomicJson, atomicText, event as runEvent, hasIpcOwner, listRuns, loadRun, RunLookupError, saveState } from '../runlog.js';
import { loadTaskSheet, validateTaskSheet } from '../tasksheet.js';
import { httpError, readJsonBody, sendJson } from './http-utils.js';
import { moveToTrash } from './trash.js';

const MAX_FILE_BYTES = 1_500_000;

async function fileExists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}

function isInsideDir(rootDir, targetFile) {
  const rel = path.relative(rootDir, targetFile);
  return Boolean(rel) && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel);
}

async function resolveSafeRunFile(cwd, runDir, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath.trim() || path.isAbsolute(relativePath) || relativePath.includes('\0')) {
    throw httpError(400, 'Enter a valid file path.', 'INVALID_PATH');
  }
  const normalized = relativePath.replaceAll('\\', '/');
  if (normalized.split('/').some(seg => seg === '..')) {
    throw httpError(403, 'Choose a file inside the run folder.', 'PATH_FORBIDDEN');
  }
  const runDirReal = await realpath(runDir);
  let resolved;
  try {
    resolved = await projectPath(cwd, path.join(runDirReal, normalized));
  } catch (error) {
    throw httpError(403, error.message, 'PATH_FORBIDDEN');
  }
  if (!isInsideDir(runDirReal, resolved)) {
    throw httpError(403, 'Choose a file inside the run folder.', 'PATH_FORBIDDEN');
  }
  return resolved;
}

async function loadRunNotFoundAs404(cwd, id) {
  try {
    return await loadRun(cwd, id);
  } catch (error) {
    if (error instanceof RunLookupError) {
      throw httpError(404, 'Run not found.', 'RUN_NOT_FOUND');
    }
    throw error;
  }
}

async function loadTaskSheetForDisplay(taskPath) {
  try {
    return await loadTaskSheet(taskPath, { warn: () => {} });
  } catch {
    // Fallback for historical run snapshots whose task.yaml predates stricter policy rules.
    try {
      const source = await readFile(taskPath, 'utf8');
      const raw = parseDocument(source).toJS();
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      const normalizeRole = (r) => {
        if (!r || typeof r !== 'object' || typeof r.tool !== 'string') return null;
        return {
          tool: r.tool,
          ...(typeof r.model === 'string' && r.model.trim() ? { model: r.model.trim() } : {}),
          ...(typeof r.focus === 'string' && r.focus.trim() ? { focus: r.focus.trim() } : {}),
          ...(typeof r.prompt === 'string' && r.prompt.trim() ? { prompt: r.prompt.trim() } : {}),
        };
      };
      const rolesObj = raw.roles && typeof raw.roles === 'object' ? raw.roles : {};
      const builder = normalizeRole(rolesObj.builder);
      const reviewer = normalizeRole(rolesObj.reviewer);
      if (typeof raw.goal !== 'string' || !builder || !reviewer) return null;
      const designer = normalizeRole(rolesObj.designer);
      return {
        goal: raw.goal,
        ...(typeof raw.role_preset === 'string' && raw.role_preset.trim() ? { role_preset: raw.role_preset.trim() } : {}),
        roles: {
          ...(designer ? { designer } : {}),
          builder,
          reviewer,
        },
        flow: Array.isArray(raw.flow) ? raw.flow : ['design', { loop: ['build', 'check', 'review'] }],
        human_review: Boolean(raw.human_review),
        checks: {
          commands: Array.isArray(raw.checks?.commands) ? raw.checks.commands.filter(c => typeof c === 'string') : [],
          screenshots: Array.isArray(raw.checks?.screenshots) ? raw.checks.screenshots : [],
        },
        review_checklist: Array.isArray(raw.review_checklist) ? raw.review_checklist.filter(c => typeof c === 'string') : [],
        stop_when: raw.stop_when && typeof raw.stop_when === 'object' ? raw.stop_when : { max_hours: 24, max_rounds: null, step_timeout_minutes: 60, stall_rounds: 2 },
      };
    } catch {
      return null;
    }
  }
}

async function collectSteps(runDir) {
  const stepsDir = path.join(runDir, 'steps');
  let entries;
  try { entries = await readdir(stepsDir, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const steps = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(stepsDir, entry.name);
    let meta = null;
    try { meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8')); } catch { /* partial step */ }
    const hasOutput = await fileExists(path.join(dir, 'output.md'));
    steps.push({
      dirName: entry.name,
      step: meta?.step ?? entry.name.replace(/^\d+-/, ''),
      round: meta?.round ?? null,
      role: meta?.role ?? null,
      tool: meta?.tool ?? null,
      model: meta?.model ?? null,
      ok: meta?.ok ?? null,
      exitCode: meta?.exitCode ?? null,
      durationMs: meta?.durationMs ?? null,
      timedOut: meta?.timedOut ?? false,
      quotaHit: meta?.quotaHit ?? false,
      authBlocked: meta?.authBlocked ?? false,
      authRequired: meta?.authRequired ?? false,
      retry: meta?.retry ?? false,
      error: meta?.error ?? null,
      hasOutput,
      outputPath: hasOutput ? `steps/${entry.name}/output.md` : null,
    });
  }
  return steps;
}

export function createRunRoutes({ cwd, getCwd, getPreferences, getEnvironmentCached, jobs, sse, applyMeetingConfig, runtimeOverrides = {} }) {
  const runTaskFn = runtimeOverrides.runTask ?? runTask;
  const resumeRunFn = runtimeOverrides.resumeRun ?? resumeRun;
  const abandonRunFn = runtimeOverrides.abandonRun ?? abandonRun;
  const restoreRunStashFn = runtimeOverrides.restoreRunStash ?? restoreRunStash;
  const resolveCwd = typeof getCwd === 'function' ? getCwd : () => cwd;
  const resolveWebSearch = async explicit => {
    if (typeof explicit === 'boolean') return explicit;
    if (typeof getPreferences === 'function') {
      const prefs = await getPreferences();
      return prefs?.webSearch !== false;
    }
    return true;
  };

  function requireCwd() {
    const active = resolveCwd();
    if (!active) {
      throw httpError(400, 'Select a project folder first.', 'NO_PROJECT');
    }
    return active;
  }

  async function viewRun(dir, state) {
    const activeJob = dir === resolveCwd() ? jobs.getActiveByTarget(state.runId) : null;
    if (!activeJob && state.status === 'running' && !await hasIpcOwner(dir, '')) {
      state = (await loadRun(dir, state.runId)).state;
      if (state.status === 'running') state = { ...state, status: 'stopped', stopReason: 'interrupted', inFlight: null };
    }
    return { state, activeJob };
  }

  async function listForDir(dir) {
    if (!dir) return [];
    let entries;
    try {
      entries = await listRuns(dir);
    } catch {
      return [];
    }
    return Promise.all(entries.map(async ({ state: saved, taskPath }) => {
      const { state, activeJob } = await viewRun(dir, saved);
      const sheet = await loadTaskSheetForDisplay(taskPath);
      const goal = sheet?.goal ?? '';
      const roles = sheet?.roles ?? null;
      const effectiveStatus = activeJob ? 'running' : state.status;
      return {
        runId: state.runId,
        task: state.task,
        title: state.title ?? null,
        goal,
        roles,
        status: effectiveStatus,
        stopReason: effectiveStatus === 'running' ? null : (state.stopReason ?? null),
        approvalStage: effectiveStatus === 'waiting_approval' ? (state.approvalStage ?? 'design') : null,
        round: state.round,
        nextStep: state.nextStep,
        branch: state.branch,
        originalBranch: state.originalBranch ?? null,
        isolation: state.isolation ?? (state.worktreePath ? 'worktree' : 'branch'),
        worktreePath: state.worktreePath ?? null,
        worktreeStatus: state.worktreeStatus ?? null,
        mergedAt: state.mergedAt ?? null,
        mergedInto: state.mergedInto ?? null,
        startedAt: state.startedAt,
        updatedAt: state.updatedAt ?? state.startedAt,
        elapsedMs: state.elapsedMs ?? 0,
        roundCount: state.rounds?.length ?? 0,
        activeJobId: activeJob?.jobId ?? null,
      };
    }));
  }

  async function handleGetRuns(_req, res) {
    const activeCwd = resolveCwd();
    if (!activeCwd) return sendJson(res, 200, { runs: [] });
    sendJson(res, 200, { runs: await listForDir(activeCwd) });
  }

  async function getRunDetail(id) {
    const activeCwd = requireCwd();
    const { runDir, state: saved, taskPath } = await loadRunNotFoundAs404(activeCwd, id);
    const { state, activeJob } = await viewRun(activeCwd, saved);
    const taskSheet = await loadTaskSheetForDisplay(taskPath);
    const hasDesign = await fileExists(path.join(runDir, 'design.md'));
    const hasReport = await fileExists(path.join(runDir, 'REPORT.md'));
    const steps = await collectSteps(runDir);
    const roundNums = new Set([
      ...(state.rounds ?? []).map(r => r.n),
      ...steps.map(s => s.round).filter(n => Number.isInteger(n)),
    ]);
    const checksByRound = {};
    const roundArtifacts = {};
    for (const n of [...roundNums].sort((a, b) => a - b)) {
      const checkRel = `checks/check-${n}.json`;
      const diffRel = `checks/diff-${n}.patch`;
      const reviewRel = `reviews/review-${n}.md`;
      const humanRel = `reviews/human-review-${n}.md`;
      let checkData = null;
      try { checkData = JSON.parse(await readFile(path.join(runDir, checkRel), 'utf8')); } catch { /* ignore */ }
      checksByRound[n] = checkData;
      roundArtifacts[n] = {
        checkPath: checkData ? checkRel : null,
        diffPath: (await fileExists(path.join(runDir, diffRel))) ? diffRel : null,
        reviewPath: (await fileExists(path.join(runDir, reviewRel))) ? reviewRel : null,
        humanReviewPath: (await fileExists(path.join(runDir, humanRel))) ? humanRel : null,
      };
    }
    const effectiveStatus = activeJob ? 'running' : state.status;
    return {
      state: {
        ...state,
        status: effectiveStatus,
        approvalStage: effectiveStatus === 'waiting_approval' ? (state.approvalStage ?? 'design') : state.approvalStage,
      },
      taskSheet,
      hasDesign,
      hasReport,
      steps,
      checksByRound,
      roundArtifacts,
      activeJobId: activeJob?.jobId ?? null,
    };
  }

  async function readRunTextFile(id, rel, maxChars = 40_000) {
    if (!rel) return null;
    try {
      const activeCwd = requireCwd();
      const { runDir } = await loadRunNotFoundAs404(activeCwd, id);
      const resolved = await resolveSafeRunFile(activeCwd, runDir, rel);
      const text = await readFile(resolved, 'utf8');
      if (text.length > maxChars) {
        return `${text.slice(0, maxChars)}\n\n[Preview truncated. Open the file for the full text.]`;
      }
      return text;
    } catch {
      return null;
    }
  }

  async function handleGetRun(_req, res, id) {
    sendJson(res, 200, await getRunDetail(id));
  }

  async function handleGetRunFile(_req, res, id, query) {
    const activeCwd = requireCwd();
    const rel = query.get('path');
    const { runDir } = await loadRunNotFoundAs404(activeCwd, id);
    const resolved = await resolveSafeRunFile(activeCwd, runDir, rel);
    let buffer;
    try { buffer = await readFile(resolved); }
    catch (error) {
      if (error.code === 'ENOENT') throw httpError(404, `File not found: ${rel}`, 'FILE_NOT_FOUND');
      throw error;
    }
    const truncated = buffer.length > MAX_FILE_BYTES;
    const content = (truncated ? buffer.subarray(0, MAX_FILE_BYTES) : buffer).toString('utf8');
    sendJson(res, 200, { path: rel, content, truncated });
  }

  async function handleGetRunShot(_req, res, id, name) {
    const activeCwd = requireCwd();
    if (!name || path.basename(name) !== name || !name.toLowerCase().endsWith('.png') || name.includes('..') || name.includes('\0')) {
      throw httpError(400, 'Invalid screenshot name.', 'INVALID_SHOT_NAME');
    }
    const { runDir } = await loadRunNotFoundAs404(activeCwd, id);
    const shotsDir = await projectPath(activeCwd, path.join(runDir, 'shots'));
    const resolved = await resolveSafeRunFile(activeCwd, runDir, `shots/${name}`);
    if (!isInsideDir(await realpath(shotsDir).catch(() => shotsDir), resolved)) {
      throw httpError(403, 'Choose a file inside the screenshots folder.', 'PATH_FORBIDDEN');
    }
    let buffer;
    try { buffer = await readFile(resolved); }
    catch (error) {
      if (error.code === 'ENOENT') throw httpError(404, `Screenshot not found: ${name}`, 'SHOT_NOT_FOUND');
      throw error;
    }
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Cache-Control': 'private, max-age=60',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
  }

  async function handleGetRunAttachment(_req, res, id, query) {
    const activeCwd = requireCwd();
    const rel = query.get('path');
    if (typeof rel !== 'string' || !/^attachments\/[^/\\]+$/.test(rel.replaceAll('\\', '/'))) {
      throw httpError(400, 'Invalid attachment path.', 'INVALID_PATH');
    }
    const { runDir } = await loadRunNotFoundAs404(activeCwd, id);
    const resolved = await resolveSafeRunFile(activeCwd, runDir, rel);
    let buffer;
    try { buffer = await readFile(resolved); }
    catch (error) {
      if (error.code === 'ENOENT') throw httpError(404, `Attachment not found: ${rel}`, 'FILE_NOT_FOUND');
      throw error;
    }
    const mime = safeServeMime(resolved);
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': 'private, max-age=60',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buffer);
  }

  function startRunJob(kind, runId, runner) {
    const job = jobs.start({
      kind,
      lockKey: 'project-run',
      targetId: runId,
      busyMessage: 'Wait for the current relay to finish or stop it first.',
      runner,
    });
    return job;
  }

  async function handleApproveRun(_req, res, id) {
    const activeCwd = requireCwd();
    const { state } = await loadRunNotFoundAs404(activeCwd, id);
    if (state.status !== 'waiting_approval') {
      throw httpError(400, `This run is ${state.status} and is not awaiting approval.`, 'INVALID_RUN_STATE');
    }
    const webSearch = await resolveWebSearch();
    const job = startRunJob('run-approve', id, ({ signal, log }) => resumeRunFn({
      cwd: activeCwd,
      runId: id,
      approve: true,
      webSearch,
      returnToOriginalBranch: true,
      onLogEvent: entry => log(entry),
      signal,
      log,
      notifyFn: runtimeOverrides.notifyFn,
      retryDelayMs: runtimeOverrides.retryDelayMs,
      onCheckpoint: nextState => {
        sse.broadcast('run.updated', {
          runId: nextState.runId,
          status: nextState.status,
          round: nextState.round,
          nextStep: nextState.nextStep,
        });
      },
    }));
    sendJson(res, 202, { jobId: job.jobId, runId: id });
  }

  async function handleReviseRun(req, res, id) {
    const activeCwd = requireCwd();
    const { state } = await loadRunNotFoundAs404(activeCwd, id);
    const body = await readJsonBody(req);
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (!note) throw httpError(400, 'Describe the changes you want.', 'INVALID_NOTE');
    const stage = state.approvalStage ?? 'design';
    if (state.status !== 'waiting_approval' || !['review', 'design'].includes(stage)) {
      throw httpError(400, 'Request changes during design or review approval.', 'INVALID_RUN_STATE');
    }
    const webSearch = await resolveWebSearch(body.webSearch);
    const job = startRunJob('run-revise', id, ({ signal, log }) => resumeRunFn({
      cwd: activeCwd,
      runId: id,
      approve: true,
      revise: note,
      allowDesignRevise: true,
      webSearch,
      returnToOriginalBranch: true,
      onLogEvent: entry => log(entry),
      signal,
      log,
      notifyFn: runtimeOverrides.notifyFn,
      retryDelayMs: runtimeOverrides.retryDelayMs,
      onCheckpoint: nextState => {
        sse.broadcast('run.updated', {
          runId: nextState.runId,
          status: nextState.status,
          round: nextState.round,
          nextStep: nextState.nextStep,
        });
      },
    }));
    sendJson(res, 202, { jobId: job.jobId, runId: id });
  }

  async function handleResumeRun(req, res, id) {
    const activeCwd = requireCwd();
    const { state } = await loadRunNotFoundAs404(activeCwd, id);
    if (!['stopped', 'running'].includes(state.status)) {
      throw httpError(400, `Cannot resume a run while its status is ${state.status}.`, 'INVALID_RUN_STATE');
    }
    const body = await readJsonBody(req);
    let extendHours = 0;
    if (body.extendHours !== undefined && body.extendHours !== null && body.extendHours !== '') {
      extendHours = Number(body.extendHours);
      if (!Number.isFinite(extendHours) || extendHours <= 0) {
        throw httpError(400, 'Enter a positive number of extra hours.', 'INVALID_EXTEND_HOURS');
      }
    }
    const webSearch = await resolveWebSearch(body.webSearch);
    const job = startRunJob('run-resume', id, ({ signal, log }) => resumeRunFn({
      cwd: activeCwd,
      runId: id,
      approve: false,
      extendHours,
      webSearch,
      returnToOriginalBranch: true,
      autoStash: true,
      onLogEvent: entry => log(entry),
      signal,
      log,
      notifyFn: runtimeOverrides.notifyFn,
      retryDelayMs: runtimeOverrides.retryDelayMs,
      onCheckpoint: nextState => {
        sse.broadcast('run.updated', {
          runId: nextState.runId,
          status: nextState.status,
          round: nextState.round,
          nextStep: nextState.nextStep,
        });
      },
    }));
    sendJson(res, 202, { jobId: job.jobId, runId: id });
  }

  async function handleMergeRun(_req, res, id) {
    const activeCwd = requireCwd();
    if (jobs.list().some(job => job.status === 'running')) {
      throw httpError(409, 'Wait for the active task to finish before merging.', 'JOB_CONFLICT');
    }
    const { runDir, state } = await loadRunNotFoundAs404(activeCwd, id);
    if (state.status !== 'approved') {
      throw httpError(400, 'Approve the relay before merging.', 'INVALID_RUN_STATE');
    }
    if (!state.branch || !state.originalBranch || state.originalBranch === 'HEAD') {
      throw httpError(400, 'Select the original branch to merge manually.', 'INVALID_BRANCH');
    }
    const merged = await mergeBranch(activeCwd, state.branch, state.originalBranch);
    if (state.worktreePath && state.worktreeStatus !== 'removed') {
      try {
        await removeWorktree(activeCwd, state.worktreePath, { runId: state.runId });
        state.worktreeStatus = 'removed';
        delete state.worktreeCleanupError;
      } catch (error) {
        state.worktreeStatus = 'cleanup_failed';
        state.worktreeCleanupError = error.message;
      }
    }
    state.mergedAt = new Date().toISOString();
    state.mergedInto = state.originalBranch;
    state.mergedCommit = merged.mergedCommit;
    state.updatedAt = state.mergedAt;
    await saveState(runDir, state);
    sse.broadcast('run.updated', { runId: state.runId, status: state.status, round: state.round, nextStep: state.nextStep });
    sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'run-merged' });
    sendJson(res, 200, { ok: true, state, merged });
  }

  async function handleAbandonRun(_req, res, id) {
    const activeCwd = requireCwd();
    if (jobs.getActiveByTarget(id)) {
      throw httpError(409, 'Stop this relay before abandoning it.', 'JOB_CONFLICT');
    }
    const abandoned = await abandonRunFn({ cwd: activeCwd, runId: id, returnToOriginalBranch: true });
    sse.broadcast('run.updated', {
      runId: abandoned.state.runId,
      status: abandoned.state.status,
      round: abandoned.state.round,
      nextStep: abandoned.state.nextStep,
    });
    sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'run-abandoned' });
    sendJson(res, 200, { ok: true, state: abandoned.state });
  }

  async function handleRestoreStash(_req, res, id) {
    const activeCwd = requireCwd();
    if (jobs.list().some(job => job.status === 'running')) {
      throw httpError(409, 'Wait for the active task to finish before restoring stashed files.', 'JOB_CONFLICT');
    }
    const restored = await restoreRunStashFn({ cwd: activeCwd, runId: id });
    sse.broadcast('run.updated', {
      runId: restored.state.runId,
      status: restored.state.status,
      round: restored.state.round,
      nextStep: restored.state.nextStep,
    });
    sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'stash-restored' });
    sendJson(res, 200, { ok: true, state: restored.state, result: restored.result });
  }

  async function handleGetTasks(_req, res) {
    const activeCwd = resolveCwd();
    if (!activeCwd) return sendJson(res, 200, { tasks: [] });
    const tasksDir = await projectPath(activeCwd, path.join('.crew', 'tasks'));
    let entries;
    try { entries = await readdir(tasksDir, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return sendJson(res, 200, { tasks: [] }); throw error; }
    const tasks = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.yaml')) continue;
      const name = entry.name.slice(0, -5);
      const taskPath = await projectPath(activeCwd, path.join('.crew', 'tasks', entry.name));
      const warnings = [];
      try {
        const sheet = await loadTaskSheet(taskPath, { warn: msg => warnings.push(String(msg)) });
        tasks.push({ name, path: `.crew/tasks/${entry.name}`, valid: true, sheet, warnings });
      } catch (error) {
        tasks.push({ name, path: `.crew/tasks/${entry.name}`, valid: false, error: error.message, warnings });
      }
    }
    sendJson(res, 200, { tasks });
  }

  function buildRawTaskSheet(body, { requireName = true } = {}) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (requireName) {
      if (!/^[\p{L}\p{N}_.-]+$/u.test(name) || ['.', '..'].includes(name)) {
        throw httpError(400, 'Use letters, numbers, underscores, hyphens or periods in the task name.', 'INVALID_TASK_NAME');
      }
    } else if (name && (!/^[\p{L}\p{N}_.-]+$/u.test(name) || ['.', '..'].includes(name))) {
      throw httpError(400, 'Use letters, numbers, underscores, hyphens or periods in the task name.', 'INVALID_TASK_NAME');
    }
    const goal = typeof body.goal === 'string' ? body.goal.trim() : '';
    if (!goal) {
      throw httpError(400, 'Describe the task goal.', 'INVALID_GOAL');
    }

    const includeDesign = body.includeDesign !== false && Boolean(body.designer);
    const roles = {};
    try {
      if (includeDesign) roles.designer = parseRoleValue(body.designer, 'roles.designer');
      roles.builder = parseRoleValue(body.builder, 'roles.builder');
      roles.reviewer = parseRoleValue(body.reviewer, 'roles.reviewer');
    } catch (error) {
      if (error.status) throw error;
      throw httpError(400, error.message, 'INVALID_ROLE');
    }

    const commands = Array.isArray(body.commands)
      ? body.commands.map(s => String(s).trim()).filter(Boolean)
      : [];
    const screenshots = Array.isArray(body.screenshots) ? body.screenshots : [];
    const checklist = Array.isArray(body.checklist)
      ? body.checklist.map(s => String(s).trim()).filter(Boolean)
      : [];

    const flow = [];
    if (includeDesign) flow.push('design');
    if (includeDesign && body.approveDesign) flow.push('approve');
    flow.push({ loop: commands.length > 0 || screenshots.length > 0 ? ['build', 'check', 'review'] : ['build', 'review'] });

    const stopWhen = {};
    if (body.maxRounds !== undefined && body.maxRounds !== '') {
      stopWhen.max_rounds = body.maxRounds === null ? null : Number(body.maxRounds);
    }
    if (body.maxHours !== undefined && body.maxHours !== null && body.maxHours !== '') {
      stopWhen.max_hours = Number(body.maxHours);
    }

    const checksObj = {};
    if (commands.length > 0) checksObj.commands = commands;
    if (screenshots.length > 0) checksObj.screenshots = screenshots;

    const rolePreset = typeof body.rolePreset === 'string' && body.rolePreset.trim()
      ? body.rolePreset.trim()
      : undefined;

    const rawSheet = {
      goal,
      ...(rolePreset ? { role_preset: rolePreset } : {}),
      roles,
      flow,
      human_review: Boolean(body.humanReview),
      ...(Object.keys(checksObj).length > 0 ? { checks: checksObj } : {}),
      ...(checklist.length > 0 ? { review_checklist: checklist } : {}),
      ...(Object.keys(stopWhen).length > 0 ? { stop_when: stopWhen } : {}),
    };
    return { name, rawSheet };
  }

  async function handleCreateTask(req, res) {
    const activeCwd = requireCwd();
    const body = await readJsonBody(req);
    const { name, rawSheet } = buildRawTaskSheet(body, { requireName: true });

    const warnings = [];
    try {
      validateTaskSheet(rawSheet, { warn: msg => warnings.push(String(msg)) });
    } catch (error) {
      throw httpError(400, error.message, 'INVALID_TASK_SHEET');
    }

    const tasksDir = await projectPath(activeCwd, path.join('.crew', 'tasks'));
    await mkdir(tasksDir, { recursive: true });
    const targetFile = await projectPath(activeCwd, path.join('.crew', 'tasks', `${name}.yaml`));
    if (!body.overwrite && await fileExists(targetFile)) {
      throw httpError(409, `A task named ${name}.yaml already exists. Choose a different name.`, 'TASK_EXISTS');
    }
    await writeFile(targetFile, `${stringify(rawSheet)}`, 'utf8');
    sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'task-created' });
    sendJson(res, 200, { ok: true, name, path: `.crew/tasks/${name}.yaml`, warnings });
  }

  function parseRoleValue(val, field) {
    if (typeof val === 'string' && val.trim()) {
      const parsed = parseWorker(val.trim(), field);
      return { tool: parsed.tool, ...(parsed.model ? { model: parsed.model } : {}) };
    }
    if (val && typeof val === 'object' && typeof val.tool === 'string' && val.tool.trim()) {
      const spec = val.model && String(val.model).trim()
        ? `${val.tool.trim()}:${String(val.model).trim()}`
        : val.tool.trim();
      const parsed = parseWorker(spec, field);
      const focus = typeof val.focus === 'string' && val.focus.trim() ? val.focus.trim() : null;
      const prompt = typeof val.prompt === 'string' && val.prompt.trim() ? val.prompt.trim() : null;
      return {
        tool: parsed.tool,
        ...(parsed.model ? { model: parsed.model } : {}),
        ...(focus ? { focus } : {}),
        ...(prompt ? { prompt } : {}),
      };
    }
    throw httpError(400, `Select a tool for ${field}.`, 'INVALID_ROLE');
  }

  async function readRelayDefaults(activeCwd, tools) {
    const installed = tools.filter(item => item.installed).map(item => item.tool);
    const fallback = resolveRecommendedRelayRoles(installed);
    if (!activeCwd) return { relayRoles: fallback, relayDefaultsError: null, defaultsSavedAtMs: null };
    try {
      const file = await projectPath(activeCwd, path.join('.crew', 'defaults.json'));
      const [rawText, fileStat] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
      const raw = JSON.parse(rawText);
      const savedAtMs = typeof raw?.updatedAt === 'string' && Number.isFinite(Date.parse(raw.updatedAt))
        ? Date.parse(raw.updatedAt)
        : fileStat.mtimeMs;
      const rr = raw?.relayRoles;
      if (!rr || typeof rr !== 'object') return { relayRoles: fallback, relayDefaultsError: null, defaultsSavedAtMs: null };
      return {
        relayRoles: {
          designer: rr.designer ? parseRoleValue(rr.designer, 'relayRoles.designer') : fallback.designer,
          builder: rr.builder ? parseRoleValue(rr.builder, 'relayRoles.builder') : fallback.builder,
          reviewer: rr.reviewer ? parseRoleValue(rr.reviewer, 'relayRoles.reviewer') : fallback.reviewer,
        },
        relayDefaultsError: null,
        defaultsSavedAtMs: savedAtMs,
      };
    } catch (error) {
      if (error.code === 'ENOENT') return { relayRoles: fallback, relayDefaultsError: null, defaultsSavedAtMs: null };
      return { relayRoles: fallback, relayDefaultsError: error.message, defaultsSavedAtMs: null };
    }
  }

  async function readFileMtimeMs(activeCwd, relativePath) {
    if (!activeCwd) return null;
    try {
      const file = await projectPath(activeCwd, relativePath);
      const st = await stat(file);
      return st.mtimeMs;
    } catch {
      return null;
    }
  }

  async function readLastUsedDefaults(activeCwd) {
    if (!activeCwd) return { meeting: null, relay: null };
    let lastMeeting = null;
    try {
      const meetings = await listMeetings(activeCwd);
      const latest = meetings[0]?.state;
      if (latest && Array.isArray(latest.participants) && latest.participants.length > 0) {
        const updatedAt = latest.updatedAt ?? latest.createdAt ?? null;
        lastMeeting = {
          meetingId: latest.meetingId,
          updatedAt,
          updatedAtMs: updatedAt && Number.isFinite(Date.parse(updatedAt)) ? Date.parse(updatedAt) : null,
          participants: latest.participants.map(p => ({
            id: p.id,
            tool: p.tool,
            model: p.model ?? null,
          })),
        };
      }
    } catch { /* ignore */ }

    let lastRelay = null;
    try {
      const runs = await listRuns(activeCwd);
      for (const entry of runs) {
        const sheet = await loadTaskSheetForDisplay(entry.taskPath);
        if (!sheet?.roles?.builder || !sheet?.roles?.reviewer) continue;
        const updatedAt = entry.state.updatedAt ?? entry.state.startedAt ?? null;
        lastRelay = {
          runId: entry.state.runId,
          updatedAt,
          updatedAtMs: updatedAt && Number.isFinite(Date.parse(updatedAt)) ? Date.parse(updatedAt) : null,
          rolePreset: sheet.role_preset ?? null,
          roles: {
            ...(sheet.roles.designer ? { designer: sheet.roles.designer } : {}),
            builder: sheet.roles.builder,
            reviewer: sheet.roles.reviewer,
          },
          includeDesign: Boolean(sheet.roles.designer && sheet.flow?.includes('design')),
          approveDesign: Boolean(sheet.flow?.includes('approve')),
          humanReview: sheet.human_review ?? true,
          maxRounds: sheet.stop_when?.max_rounds ?? null,
        };
        break;
      }
    } catch { /* ignore */ }

    return { meeting: lastMeeting, relay: lastRelay };
  }

  async function handleStartRun(req, res) {
    const activeCwd = requireCwd();
    const body = await readJsonBody(req, 40 * 1024 * 1024);
    const taskName = typeof body.taskName === 'string' ? body.taskName.trim() : '';
    let attachments = [];
    try { attachments = normalizeAttachmentInputs(body.attachments); }
    catch (error) { throw httpError(400, error.message, 'INVALID_ATTACHMENTS'); }
    const warnings = [];
    const warn = msg => warnings.push(String(msg));
    let sheet;
    let draft;
    let name = taskName;
    if (body.sheetDraft !== undefined) {
      if (!body.sheetDraft || typeof body.sheetDraft !== 'object' || Array.isArray(body.sheetDraft)) {
        throw httpError(400, 'Enter a valid task draft.', 'INVALID_TASK_SHEET');
      }
      const built = buildRawTaskSheet(body.sheetDraft, { requireName: !body.dryRun });
      name = built.name || taskName || 'preview';
      draft = built.rawSheet;
      try { sheet = validateTaskSheet(draft, { warn }); }
      catch (error) { throw httpError(400, error.message, 'INVALID_TASK_SHEET'); }
    } else {
      if (!/^[\p{L}\p{N}_.-]+$/u.test(taskName) || ['.', '..'].includes(taskName)) {
        throw httpError(400, 'Enter a valid task name.', 'INVALID_TASK_NAME');
      }
      const taskPath = await projectPath(activeCwd, path.join('.crew', 'tasks', `${taskName}.yaml`));
      if (!await fileExists(taskPath)) throw httpError(404, `Task not found: .crew/tasks/${taskName}.yaml`, 'TASK_NOT_FOUND');
      sheet = await loadTaskSheet(taskPath, { warn });
    }
    if (body.dryRun) {
      const steps = sheet.flow.map(step => typeof step === 'string' ? step : `Repeat (${step.loop.join(' → ')})`).join(' → ');
      const first = sheet.flow.find(step => step !== 'approve');
      const role = first === 'design' ? 'designer' : 'builder';
      const previewAttachments = [
        ...(sheet.attachments ?? []).map(p => ({ name: path.basename(p), path: `attachments/${path.basename(p)}`, kind: /\.(png|jpe?g|webp|gif|bmp)$/i.test(p) ? 'image' : 'file', size: 0 })),
        ...attachments.map(a => {
          const base = a.name || (a.path ? path.basename(a.path) : 'file');
          return { name: base, path: `attachments/${base}`, kind: /\.(png|jpe?g|webp|gif|bmp)$/i.test(base) ? 'image' : 'file', size: 0 };
        }),
      ];
      const state = { round: 1, rounds: [], ...(previewAttachments.length ? { attachments: previewAttachments } : {}) };
      const runDir = await projectPath(activeCwd, '.crew/runs/<run-id>');
      const context = await promptContext({ cwd: activeCwd, sheet, state, runDir, role });
      const prompt = await renderPrompt(role, context);
      const decisions = context.decisions ? await readFile(context.decisions, 'utf8') : '';
      return sendJson(res, 200, {
        dryRun: true,
        taskName: name,
        goal: sheet.goal,
        steps,
        role,
        roleFocus: sheet.roles[role]?.focus ?? null,
        rolePrompt: sheet.roles[role]?.prompt ?? null,
        tool: sheet.roles[role].tool,
        model: sheet.roles[role].model ?? null,
        prompt,
        decisions,
        warnings,
      });
    }

    const isolation = body.isolation === 'branch' ? 'branch' : 'worktree';
    const wt = await inspectWorktree(activeCwd);
    if (!wt.hasCommit) {
      if (wt.userFiles.length === 0) {
        await createInitialCommit(activeCwd, 'chore: initial commit');
      } else {
        throw httpError(400, 'Create the first commit before starting a relay.', 'NO_INITIAL_COMMIT', {
          files: wt.userFiles,
          allFiles: wt.dirtyFiles,
          crewFiles: wt.crewFiles,
          userFiles: wt.userFiles,
        });
      }
    } else if (isolation === 'branch') {
      if (wt.crewFiles.length > 0 && wt.userFiles.length === 0) {
        await commitCrewFiles(activeCwd, 'crew: setup');
      } else if (wt.userFiles.length > 0) {
        throw httpError(
          400,
          `Uncommitted changes in ${wt.userFiles.join(', ')}.`,
          'DIRTY_WORKTREE',
          {
            files: wt.userFiles,
            allFiles: wt.dirtyFiles,
            crewFiles: wt.crewFiles,
            userFiles: wt.userFiles,
          },
        );
      }
    }

    const webSearch = await resolveWebSearch(body.webSearch);
    const stashedUserChanges =
      body.stashedUserChanges && typeof body.stashedUserChanges === 'object'
        ? body.stashedUserChanges
        : null;

    let resolveCreated, rejectCreated;
    const createdPromise = new Promise((resolve, reject) => {
      resolveCreated = resolve;
      rejectCreated = reject;
    });
    let created = false;
    const job = jobs.start({
      kind: 'run-start',
      lockKey: 'project-run',
      targetId: null,
      busyMessage: 'Wait for the current relay to finish or stop it first.',
      runner: async ({ signal, log, setTargetId }) => {
        try {
          return await runTaskFn({
            cwd: activeCwd,
            taskName: name,
            ...(draft ? { sheet: draft } : {}),
            isolation,
            webSearch,
            ...(attachments.length ? { attachments } : {}),
            stashedUserChanges,
            returnToOriginalBranch: true,
            onLogEvent: entry => log(entry),
            signal,
            log,
            notifyFn: runtimeOverrides.notifyFn,
            retryDelayMs: runtimeOverrides.retryDelayMs,
            onCreated: (runId, nextState) => {
              created = true;
              setTargetId(runId);
              sse.broadcast('run.updated', {
                runId,
                status: nextState.status,
                round: nextState.round,
                nextStep: nextState.nextStep,
              });
              resolveCreated(runId);
            },
            onCheckpoint: nextState => {
              sse.broadcast('run.updated', {
                runId: nextState.runId,
                status: nextState.status,
                round: nextState.round,
                nextStep: nextState.nextStep,
              });
            },
          });
        } catch (error) {
          if (!created) rejectCreated(error);
          throw error;
        } finally {
          if (!created) rejectCreated(new Error('Crew could not create the relay record.'));
        }
      },
    });
    const runId = await createdPromise.catch(error => {
      throw httpError(400, error.message, error.code || 'RUN_START_FAILED', error.details ?? null);
    });
    sendJson(res, 202, { jobId: job.jobId, runId, warnings });
  }

  async function buildDefaultsPayload(activeCwd, forceRefresh = false) {
    let meetingConfig = null;
    let meetingConfigError = null;
    if (activeCwd) {
      try { meetingConfig = await loadMeetingConfig(activeCwd, undefined, () => {}); }
      catch (error) { meetingConfigError = error.message; }
    }
    const environment = await getEnvironmentCached({ cwd: activeCwd, forceRefresh });
    const { tools } = environment;
    const installed = tools.filter(item => item.installed).map(item => item.tool);
    const recommendedParticipants = resolveRecommendedMeetingParticipants(installed);
    const recommendedPreset = {
      participants: recommendedParticipants,
      summarizer: recommendedParticipants[0] ?? { tool: 'claude', model: 'claude-opus-5-5' },
      relayRoles: resolveRecommendedRelayRoles(installed),
      maxRounds: RECOMMENDED_RELAY_MAX_ROUNDS,
    };
    const [
      { relayRoles, relayDefaultsError, defaultsSavedAtMs },
      meetingYamlMs,
      lastUsed,
    ] = await Promise.all([
      readRelayDefaults(activeCwd, tools),
      readFileMtimeMs(activeCwd, path.join('.crew', 'meeting.yaml')),
      readLastUsedDefaults(activeCwd),
    ]);
    if (resolveCwd() !== activeCwd) throw httpError(409, 'The active project has changed. Refresh the view.', 'PROJECT_CHANGED');
    return {
      ...environment,
      meetingConfig,
      meetingConfigError,
      relayRoles,
      relayDefaultsError,
      recommendedPreset,
      lastUsed,
      projectConfigMtimes: {
        meetingYamlMs,
        defaultsJsonMs: defaultsSavedAtMs,
      },
    };
  }

  async function handleGetDefaults(_req, res, query) {
    const activeCwd = resolveCwd();
    sendJson(res, 200, await buildDefaultsPayload(activeCwd, query?.get('refresh') === '1'));
  }

  async function handleSaveDefaults(req, res) {
    const activeCwd = requireCwd();
    const body = await readJsonBody(req);
    let roles;
    if (body.relayRoles !== undefined) {
      if (!body.relayRoles || typeof body.relayRoles !== 'object') {
        throw httpError(400, 'Choose a valid role for each relay step.', 'INVALID_ROLE');
      }
      try {
        roles = {
          designer: parseRoleValue(body.relayRoles.designer, 'relayRoles.designer'),
          builder: parseRoleValue(body.relayRoles.builder, 'relayRoles.builder'),
          reviewer: parseRoleValue(body.relayRoles.reviewer, 'relayRoles.reviewer'),
        };
      } catch (error) {
        throw httpError(400, error.message, 'INVALID_ROLE');
      }
    }
    if (['participants', 'summarizer', 'timeoutMinutes', 'webSearch'].some(key => body[key] !== undefined)) {
      await applyMeetingConfig(activeCwd, body);
    }
    if (roles) {
      const crewDir = await projectPath(activeCwd, '.crew');
      await mkdir(crewDir, { recursive: true });
      const defaultsFile = await projectPath(activeCwd, path.join('.crew', 'defaults.json'));
      await atomicJson(defaultsFile, { relayRoles: roles, updatedAt: new Date().toISOString() });
    }
    sse.broadcast('project.changed', { cwd: activeCwd, projectName: path.basename(activeCwd), reason: 'defaults-updated' });
    sendJson(res, 200, { ok: true, ...(await buildDefaultsPayload(activeCwd)) });
  }

  async function handleUpdateRun(req, res, id) {
    const activeCwd = requireCwd();
    if (jobs.getActiveByTarget(id)) {
      throw httpError(409, 'Wait for the relay to finish before renaming it.', 'RUN_BUSY');
    }
    const { runDir, state } = await loadRunNotFoundAs404(activeCwd, id);
    if (state.status === 'running') {
      throw httpError(409, 'Wait for the relay to finish before renaming it.', 'RUN_BUSY');
    }
    const body = await readJsonBody(req);
    if (typeof body.title !== 'string' || /[\r\n]/.test(body.title) || Array.from(body.title.trim()).length > 120) {
      throw httpError(400, 'Use a single line of up to 120 characters for the relay name.', 'INVALID_TITLE');
    }
    const trimmed = body.title.trim();
    if (trimmed) {
      state.title = trimmed;
    } else {
      delete state.title;
    }
    state.updatedAt = new Date().toISOString();
    await saveState(runDir, state);
    sse.broadcast('run.updated', { runId: id, status: state.status, reason: 'renamed' });
    sendJson(res, 200, { ok: true, state });
  }

  async function handleUpdateRunRoles(req, res, id) {
    const activeCwd = requireCwd();
    if (jobs.getActiveByTarget(id)) {
      throw httpError(409, 'Wait for the current step to finish before switching role models.', 'RUN_BUSY');
    }
    const { runDir, state, taskPath } = await loadRunNotFoundAs404(activeCwd, id);
    if (state.status === 'running') {
      throw httpError(409, 'Wait for the current step to finish before switching role models.', 'RUN_BUSY');
    }
    if (state.status === 'approved') {
      throw httpError(400, 'Role models are locked after approval.', 'INVALID_RUN_STATE');
    }
    const body = await readJsonBody(req);
    const sheet = await loadTaskSheet(taskPath, { warn: () => {} });
    const nextRoles = {
      ...(sheet.roles.designer ? { designer: sheet.roles.designer } : {}),
      builder: sheet.roles.builder,
      reviewer: sheet.roles.reviewer,
    };
    const mergeRoleUpdate = (existing, incoming, field) => {
      const parsed = parseRoleValue(incoming, field);
      const isObj = incoming && typeof incoming === 'object';
      return {
        ...parsed,
        ...(!isObj && existing?.focus ? { focus: existing.focus } : {}),
        ...(!isObj && existing?.prompt ? { prompt: existing.prompt } : {}),
      };
    };
    try {
      if (body.designer !== undefined) {
        if (!sheet.roles.designer && !sheet.flow.includes('design')) {
          throw httpError(400, 'Add a design step to assign a designer.', 'INVALID_ROLES');
        }
        nextRoles.designer = mergeRoleUpdate(sheet.roles.designer, body.designer, 'roles.designer');
      }
      if (body.builder !== undefined) {
        nextRoles.builder = mergeRoleUpdate(sheet.roles.builder, body.builder, 'roles.builder');
      }
      if (body.reviewer !== undefined) {
        nextRoles.reviewer = mergeRoleUpdate(sheet.roles.reviewer, body.reviewer, 'roles.reviewer');
      }
    } catch (error) {
      if (error.status) throw error;
      throw httpError(400, error.message, 'INVALID_ROLES');
    }

    const rawSource = await readFile(taskPath, 'utf8');
    const yamlObj = parseDocument(rawSource, { uniqueKeys: true }).toJS({ maxAliasCount: 100 });
    yamlObj.roles = nextRoles;
    let validated;
    try {
      validated = validateTaskSheet(yamlObj, { warn: () => {} });
    } catch (error) {
      throw httpError(400, error.message, 'INVALID_ROLES');
    }

    await atomicText(taskPath, `${stringify(yamlObj)}`);
    state.updatedAt = new Date().toISOString();
    await saveState(runDir, state);
    await runEvent(runDir, { step: 'roles_updated', roles: validated.roles });
    sse.broadcast('run.updated', { runId: id, status: state.status, reason: 'roles' });
    sendJson(res, 200, { ok: true, taskSheet: validated });
  }

  async function handleDeleteRun(_req, res, id) {
    const activeCwd = requireCwd();
    if (jobs.getActiveByTarget(id)) {
      throw httpError(409, 'Stop the relay before moving its record to the trash.', 'RUN_BUSY');
    }
    const release = await acquireIpcLock(activeCwd, '', 'Wait for the active relay before moving this record.').catch(error => {
      if (error.code === 'EADDRINUSE') throw httpError(409, error.message, 'RUN_BUSY');
      throw error;
    });
    try {
      const { runDir, state } = await loadRunNotFoundAs404(activeCwd, id);
      const curBranch = await currentBranch(activeCwd).catch(() => null);
      if (
        state.status === 'waiting_approval' ||
        (!state.worktreePath && curBranch && state.branch === curBranch &&
          ['running', 'stopped'].includes(state.status) && state.stopReason !== 'abandoned')
      ) {
        throw httpError(409, 'Finish the relay or leave its branch before moving this record.', 'RELAY_IN_PROGRESS',
          { runId: state.runId, branch: state.branch, status: state.status });
      }
      // Records and worktrees have different lifetimes. Never discard a worktree from the history menu.
      await moveToTrash(runDir);
    } finally { await release(); }
    sse.broadcast('run.updated', { runId: id, status: 'deleted', reason: 'deleted' });
    sendJson(res, 200, { ok: true, deleted: id });
  }

  return {
    listForDir,
    getRunDetail,
    readRunTextFile,
    handleGetRuns,
    handleGetRun,
    handleGetRunFile,
    handleGetRunShot,
    handleGetRunAttachment,
    handleApproveRun,
    handleReviseRun,
    handleResumeRun,
    handleMergeRun,
    handleAbandonRun,
    handleRestoreStash,
    handleGetTasks,
    handleCreateTask,
    handleStartRun,
    handleGetDefaults,
    handleSaveDefaults,
    handleUpdateRun,
    handleUpdateRunRoles,
    handleDeleteRun,
  };
}
