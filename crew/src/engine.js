import path from 'node:path';
import { readFile, writeFile, access, mkdir, copyFile, realpath } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { loadTaskSheet, validateTaskSheet } from './tasksheet.js';
import { renderPrompt } from './prompts.js';
import { parseVerdict } from './verdict.js';
import { getAdapter } from './adapters/index.js';
import {
  formatAttachmentsForPrompt,
  materializeAttachments,
  normalizeAttachmentInputs,
} from './attachments.js';
import { projectPath } from './paths.js';
import * as gitops from './gitops.js';
import * as runlog from './runlog.js';
import { runChecks } from './checks.js';
import { notify } from './notify.js';
import { createStateStore } from './ui/state-store.js';

async function resolveEngineWebSearch(explicit) {
  if (typeof explicit === 'boolean') return explicit;
  try {
    const prefs = await createStateStore().loadPreferences();
    return prefs.webSearch !== false;
  } catch {
    return true;
  }
}

const roleFor = { design: 'designer', build: 'builder', review: 'reviewer' };
const names = { design: 'Design', build: 'Build', check: 'Checks', review: 'Review', commit: 'Commit' };
const hours = 3_600_000;
export function exitCode(state) { return state.status === 'error' ? 1 : state.status === 'stopped' ? 2 : 0; }
export function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  return seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`
    : seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}
async function present(file) { try { await access(file); return true; } catch (error) { if (error.code !== 'ENOENT') throw error; return false; } }
function isWorktreeRun(state) { return Boolean(state?.worktreePath); }
function sameFsPath(a, b) {
  if (!a || !b) return false;
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

async function mirrorFileToWorktree({ cwd, workCwd, runDir, sourcePath, isDecisions = false }) {
  if (!sourcePath || !workCwd || sameFsPath(cwd, workCwd)) return sourcePath;
  const repoReal = await realpath(cwd).catch(() => path.resolve(cwd));
  const workReal = await realpath(workCwd).catch(() => path.resolve(workCwd));
  if (sameFsPath(repoReal, workReal)) return sourcePath;
  const sourceAbs = await realpath(path.resolve(repoReal, sourcePath)).catch(() => path.resolve(repoReal, sourcePath));
  if (!(await present(sourceAbs))) return '';
  const runReal = await realpath(runDir).catch(() => path.resolve(repoReal, runDir));
  if (isDecisions) {
    const wtDecisions = path.join(workReal, 'DECISIONS.md');
    if (await present(wtDecisions)) {
      const [srcBuf, wtBuf] = await Promise.all([readFile(sourceAbs), readFile(wtDecisions)]);
      if (Buffer.compare(srcBuf, wtBuf) === 0) return wtDecisions;
    }
    const relRun = path.relative(repoReal, runReal);
    const dest = path.join(workReal, relRun, 'DECISIONS.md');
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(sourceAbs, dest);
    return dest;
  }
  const relFromCwd = path.relative(repoReal, sourceAbs);
  const relPosix = relFromCwd.split(path.sep).join('/');
  const dest = relPosix.startsWith('.crew/runs/')
    ? path.join(workReal, relFromCwd)
    : path.join(workReal, path.relative(repoReal, runReal), 'context', path.basename(sourceAbs));
  await mkdir(path.dirname(dest), { recursive: true });
  await copyFile(sourceAbs, dest);
  return dest;
}

export async function promptContext({ cwd, workCwd = cwd, sheet, state, runDir, role = null }) {
  const decisions = await projectPath(cwd, 'DECISIONS.md');
  const design = path.join(runDir, 'design.md');
  const designFeedbackFile = path.join(runDir, 'design-feedback.md');
  const previous = state.rounds.find(round => round.n === state.round - 1);
  const current = state.rounds.find(round => round.n === state.round);
  const hasDesignFeedback = await present(designFeedbackFile);
  const roleCfg = role ? sheet.roles?.[role] : null;
  const rolePrompt = typeof roleCfg?.prompt === 'string' ? roleCfg.prompt.trim() : '';
  const roleFocus = typeof roleCfg?.focus === 'string' ? roleCfg.focus.trim() : '';
  const mirror = (file, opts = {}) => mirrorFileToWorktree({ cwd, workCwd, runDir, sourcePath: file, ...opts });
  const decisionsValue = await present(decisions) ? await mirror(decisions, { isDecisions: true }) : '';
  const designValue = await present(design) ? await mirror(design) : '';
  const designFeedbackPathValue = hasDesignFeedback ? await mirror(designFeedbackFile) : '';
  const prevReviewValue = previous?.reviewPath ? await mirror(previous.reviewPath) : '';
  const prevCheckValue = previous?.checkPath ? await mirror(previous.checkPath) : '';
  const diffValue = current?.diffPath ? await mirror(current.diffPath) : '';
  const checkValue = current?.checkPath ? await mirror(current.checkPath) : '';
  const okShots = (current?.screenshots ?? []).filter(shot => shot.ok);
  const screenshotValues = await Promise.all(
    okShots.map(shot => (sameFsPath(cwd, workCwd) ? shot.path : mirror(shot.path))),
  );
  const storedAttachments = Array.isArray(state?.attachments) ? state.attachments : [];
  let attachmentsValue = '';
  if (storedAttachments.length) {
    const mirroredAttachmentMap = new Map();
    for (const item of storedAttachments) {
      const sourceAbs = path.join(runDir, item.path);
      const accessible = await mirror(sourceAbs);
      if (accessible) mirroredAttachmentMap.set(item, accessible);
    }
    attachmentsValue = formatAttachmentsForPrompt(
      storedAttachments.filter(item => mirroredAttachmentMap.has(item)),
      item => mirroredAttachmentMap.get(item),
    );
  } else if (Array.isArray(sheet?.attachments) && sheet.attachments.length) {
    attachmentsValue = sheet.attachments.map(p => `- [File] \`${p}\``).join('\n');
  }
  return {
    cwd, goal: sheet.goal,
    role_focus: roleFocus,
    role_prompt: rolePrompt,
    checklist: sheet.review_checklist.map(item => `- ${item}`).join('\n'),
    decisions: decisionsValue,
    attachments: attachmentsValue,
    design_path: designValue,
    design_feedback: hasDesignFeedback ? await readFile(designFeedbackFile, 'utf8') : '',
    design_feedback_path: designFeedbackPathValue,
    round: state.round,
    prev_review_path: prevReviewValue, prev_check_path: prevCheckValue,
    diff_path: diffValue, check_path: checkValue,
    screenshot_paths: screenshotValues.filter(Boolean).join('\n'),
    malformed_note: previous?.malformed ? 'The previous review lacked a valid verdict. Read the review and check results and address the specific issues. The reviewer must give the VERDICT on the final line.' : '',
  };
}

function requiredFixCount(text) {
  const section = /^#{1,6}[ \t]*(?:Required[ \t]+fixes\b|必须修改)[^\r\n]*\r?\n([\s\S]*?)(?=^#{1,6}[ \t]|(?![\s\S]))/im.exec(text)?.[1];
  return section ? (section.match(/^\s*\d+[.)、]\s*/gm) ?? []).length : 0;
}

export async function writeReport({ runDir, state, sheet }) {
  const rounds = state.rounds.map(round => `| ${round.n} | ${round.commit?.slice(0, 10) ?? '—'} | ${round.changedFiles ?? '—'} | ${round.checksPassed === null || round.checksPassed === undefined ? 'Not run' : round.checksPassed ? 'Passed' : 'Failed'} | ${round.verdict ?? 'Not reviewed'} | ${round.requiredFixes ?? '—'} |`).join('\n');
  const original = state.originalBranch;
  const approvalHint = state.approvalStage === 'review'
    ? `Read the review and check results for this round. Run crew approve ${state.runId} to approve or crew revise ${state.runId} --note "feedback" to request changes.`
    : 'Read design.md, then run crew approve.';
  const quote = value => `'${String(value).replaceAll("'", "''")}'`;
  const commands = state.branch && state.baseCommit ? `git diff ${state.baseCommit}..${state.branch}\ngit log --oneline ${state.baseCommit}..${state.branch}\n${original && original !== 'HEAD' ? `git switch ${quote(original)}\ngit merge --no-ff ${quote(state.branch)}` : '# This run started with a detached HEAD. Choose a target branch before merging manually.'}` : '# The run branch has not been created yet.';
  const worktreeLine = state.worktreePath
    ? `\n\nIsolated worktree: ${state.worktreePath} (${state.worktreeStatus === 'removed' ? 'removed automatically' : state.worktreeStatus === 'cleanup_failed' ? 'cleanup failed, inspect manually' : state.worktreeStatus === 'active' ? 'active' : 'pending'})`
    : '';
  const text = `# Crew run report\n\n## Goal\n\n${sheet.goal}\n\n## Result\n\nTask: ${state.task}\n\nRun: ${state.runId}\n\nStatus: ${state.status}\n\nStop reason: ${state.stopReason ?? 'None'}\n\nElapsed time: ${duration(state.elapsedMs)} (${state.elapsedMs} ms)\n\nBranch: ${state.branch ?? 'Not created'}${worktreeLine}\n\nNext step: ${state.nextStep}\n\n## Results by round\n\n| Round | Commit | Files changed | Checks | Verdict | Required fixes |\n| --- | --- | --- | --- | --- | --- |\n${rounds || '| — | — | — | — | — | — |'}\n\n## Inspect changes and merge manually\n\n\`\`\`powershell\n${commands}\n\`\`\`\n\n${state.status === 'waiting_approval' ? approvalHint : state.status === 'stopped' ? `Resolve the issue that stopped the run, then run crew resume ${state.runId}. Add --extend-hours 12 to extend the time limit by 12 hours.` : ''}\n${state.error ? `\nError: ${state.error}\n` : ''}`;
  await writeFile(path.join(runDir, 'REPORT.md'), text, 'utf8');
}

async function toolsReady(sheet) {
  const used = [...new Set(Object.values(sheet.roles).map(role => role.tool))];
  for (const tool of used) if (!(await getAdapter(tool).probe()).installed) {
    throw new Error(`Install ${tool}, add it to PATH, then run crew doctor.`);
  }
}

async function initializationBranch(cwd, state) {
  const actual = await gitops.currentBranch(cwd);
  if (![state.originalBranch, state.branch].includes(actual) || await gitops.head(cwd) !== state.baseCommit) {
    throw new Error(`Setup is incomplete. Switch to branch ${state.originalBranch} or ${state.branch} and verify that HEAD is still at ${state.baseCommit} before running crew resume.`);
  }
  return actual;
}

function wait(ms, signal) {
  if (signal?.aborted || ms <= 0) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

async function drive({ cwd, workCwd: initialWorkCwd = null, sheet, runDir, state, signal, log = console.log, onLogEvent = null, notifyFn = notify,
  retryDelayMs = 30_000, onStep = async () => {}, onCheckpoint, playwrightLoader, returnToOriginalBranch = false, webSearch = true }) {
  const worktreeMode = isWorktreeRun(state);
  let workCwd = worktreeMode ? (initialWorkCwd ?? await projectPath(cwd, state.worktreePath)) : cwd;
  const sessionStart = performance.now();
  const initialElapsed = state.elapsedMs;
  let writes = Promise.resolve();
  let heartbeatError;
  const elapsed = () => initialElapsed + Math.round(performance.now() - sessionStart);
  const maximum = () => (sheet.stop_when.max_hours + (state.extendedHours ?? 0)) * hours;
  const remaining = () => Math.max(0, maximum() - elapsed());
  const checkpoint = () => {
    state.elapsedMs = elapsed();
    state.updatedAt = new Date().toISOString();
    const snapshot = structuredClone(state);
    writes = writes.then(async () => {
      await runlog.saveState(runDir, snapshot);
      await onCheckpoint?.(snapshot, runDir);
    });
    return writes;
  };
  const say = text => log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${text}`);
  const emit = (event, vars, text) => {
    if (onLogEvent) onLogEvent({ event, vars, line: text });
    else say(text);
  };
  const record = data => runlog.event(runDir, { round: state.round, ...data });
  const current = () => {
    let round = state.rounds.find(item => item.n === state.round);
    if (!round) { round = { n: state.round, commit: null, changedFiles: null, checksPassed: null, verdict: null }; state.rounds.push(round); }
    return round;
  };
  const maybeReturnBranch = async status => {
    if (!returnToOriginalBranch || !['approved', 'stopped', 'error'].includes(status)) return;
    if (!state.branch || !state.originalBranch || state.originalBranch === 'HEAD') return;
    try {
      const wt = await gitops.inspectWorktree(cwd);
      if (wt.branch === state.branch && wt.dirtyFiles.length === 0) {
        await gitops.switchBranch(cwd, state.originalBranch);
        await record({ step: 'branch', result: 'returned', branch: state.originalBranch });
        emit('run.branch_returned', { branch: state.originalBranch }, `Switched back to the original branch ${state.originalBranch}.`);
      }
    } catch { /* preserve finished state even if branch switch fails */ }
  };
  const maybeRestoreStash = async status => {
    if (!returnToOriginalBranch || !['approved', 'stopped', 'error'].includes(status)) return;
    if (state.stashedUserChanges?.restoreStatus !== 'stashed') return;
    try {
      const wt = await gitops.inspectWorktree(cwd);
      if (state.originalBranch && state.originalBranch !== 'HEAD' && wt.branch !== state.originalBranch) {
        return;
      }
      const popped = await gitops.popCrewStash(cwd, state.stashedUserChanges);
      if (popped.restored || popped.missing) {
        state.stashedUserChanges = {
          ...state.stashedUserChanges,
          restoreStatus: 'restored',
          restoredAt: new Date().toISOString(),
          restoreError: null,
        };
        await checkpoint();
        await record({ step: 'stash', result: popped.missing ? 'missing' : 'restored', files: state.stashedUserChanges.files });
        emit(
          'run.stash_restored',
          { count: state.stashedUserChanges.files?.length ?? 0 },
          `Restored ${state.stashedUserChanges.files?.length ?? 0} files from the stash.`,
        );
      } else if (popped.conflict) {
        state.stashedUserChanges = {
          ...state.stashedUserChanges,
          restoreStatus: 'conflict',
          restoreError: popped.error ?? 'stash pop conflict',
        };
        await checkpoint();
        await record({ step: 'stash', result: 'conflict', error: popped.error ?? null });
        emit(
          'run.stash_conflict',
          { count: state.stashedUserChanges.files?.length ?? 0 },
          'Restoring the stash caused a conflict. Restore the files manually.',
        );
      }
    } catch (error) {
      state.stashedUserChanges = {
        ...state.stashedUserChanges,
        restoreStatus: 'conflict',
        restoreError: error.message,
      };
      await checkpoint().catch(() => {});
    }
  };
  const maybeCleanupWorktree = async status => {
    if (!worktreeMode || status !== 'approved') return;
    try {
      await gitops.removeWorktree(cwd, state.worktreePath, { runId: state.runId });
      state.worktreeStatus = 'removed';
      delete state.worktreeCleanupError;
      await checkpoint();
      await record({ step: 'worktree', result: 'removed', worktreePath: state.worktreePath });
      emit('run.worktree_removed', { worktreePath: state.worktreePath }, `Removed the isolated worktree at ${state.worktreePath}.`);
    } catch (error) {
      state.worktreeStatus = 'cleanup_failed';
      state.worktreeCleanupError = error.message;
      await checkpoint().catch(() => {});
      await record({ step: 'worktree', result: 'cleanup_failed', worktreePath: state.worktreePath, error: error.message }).catch(() => {});
    }
  };
  const finish = async (status, reason = null) => {
    state.status = status;
    state.stopReason = reason;
    state.inFlight = null;
    await checkpoint();
    await record({ step: 'report', result: status, reason, elapsedMs: state.elapsedMs });
    if (worktreeMode) {
      await maybeCleanupWorktree(status);
    } else {
      await maybeReturnBranch(status);
      await maybeRestoreStash(status);
    }
    await writeReport({ runDir, state, sheet });
    emit(
      'run.finished',
      { task: state.task, status, reason, elapsedMs: state.elapsedMs },
      `${state.task} ${status}${reason ? ` (${reason})` : ''} · Elapsed ${duration(state.elapsedMs)}`,
    );
    if (['approved', 'waiting_approval', 'stopped'].includes(status)) {
      try {
        const notification = await notifyFn({ cwd, task: state.task, status, runDir });
        if (notification?.ok === false) await record({ step: 'notify', result: 'failed', error: notification.error });
      } catch (error) { await record({ step: 'notify', result: 'failed', error: error.message }); }
    }
    return { state, runDir, exitCode: exitCode(state) };
  };
  const stop = reason => finish('stopped', reason);
  const boundary = async (step, phase) => {
    await onStep({ step, round: state.round, phase, state: structuredClone(state), runDir });
    if (signal?.aborted) return 'interrupted';
    if (remaining() <= 0) return 'max_hours';
    return null;
  };
  const worker = async step => {
    const role = roleFor[step];
    const { tool, model } = sheet.roles[role];
    const mode = step === 'build' ? 'write' : 'read';
    const ctx = await promptContext({ cwd, workCwd, sheet, state, runDir, role });
    const prompt = await renderPrompt(role, ctx);
    const attachmentImages = [];
    for (const item of state.attachments ?? []) {
      if (item.kind !== 'image') continue;
      const accessible = await mirrorFileToWorktree({
        cwd,
        workCwd,
        runDir,
        sourcePath: path.join(runDir, item.path),
      });
      if (accessible) attachmentImages.push(accessible);
    }
    if (step === 'review' && ctx.screenshot_paths) {
      for (const shotLine of ctx.screenshot_paths.split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
        attachmentImages.push(path.isAbsolute(shotLine) ? shotLine : path.resolve(workCwd, shotLine));
      }
    }
    const images = [...new Set(attachmentImages)];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (signal?.aborted) return { stop: 'interrupted' };
      if (remaining() <= 0) return { stop: 'max_hours' };
      await gitops.assertBranch(workCwd, state.branch);
      if (step === 'build' && (attempt > 0 || state.restoreBuild)) {
        const recovery = path.join(runDir, 'recovery', `r${state.round}-${Date.now()}-attempt-${attempt}`);
        await gitops.restoreRound(workCwd, state.roundBaseCommit, recovery, { artifactRoot: cwd });
        state.restoreBuild = false;
      }
      const stepDir = await runlog.nextStepDir(runDir, state, step);
      state.inFlight = { step, attempt, stepDir, startedAt: new Date().toISOString() };
      await checkpoint();
      emit(
        'run.step_start',
        { step, role, tool, model: model ?? null, round: step === 'design' ? null : state.round, retry: attempt > 0 },
        `${step === 'design' ? '' : `Round ${state.round} · `}${names[step]} started · ${role} (${tool}${model ? ` / ${model}` : ''})${attempt ? ' (retry)' : ''}`,
      );
      await record({ step, role, tool, model: model ?? null, mode, result: 'start', retry: attempt > 0 });
      const limited = await boundary(step, 'start');
      if (limited) return { stop: limited };
      const result = await getAdapter(tool).run({ prompt, model, mode, cwd: workCwd, repoRoot: cwd, stepDir, signal,
        webSearch: webSearch !== false,
        ...(images.length ? { images } : {}),
        timeoutMs: Math.max(1, Math.min(sheet.stop_when.step_timeout_minutes * 60_000, remaining())) });
      const metadataFile = path.join(stepDir, 'meta.json');
      const metadata = JSON.parse(await readFile(metadataFile, 'utf8'));
      await runlog.atomicJson(metadataFile, { ...metadata, retry: attempt > 0, attempt, round: state.round, role });
      await record({ step, result: result.ok ? 'ok' : 'failed', durationMs: result.durationMs,
        exitCode: result.exitCode, timedOut: result.timedOut, quotaHit: result.quotaHit,
        authBlocked: Boolean(result.authBlocked), authRequired: Boolean(result.authRequired),
        error: result.error, retry: attempt > 0 });
      emit(
        'run.step_end',
        { step, ok: Boolean(result.ok), error: result.error ?? null, durationMs: result.durationMs },
        `${names[step]} ${result.ok ? 'completed' : result.error} · ${duration(result.durationMs)}`,
      );
      const stopped = await boundary(step, 'end');
      if (stopped) return { stop: stopped };
      if (result.interrupted) return { stop: 'interrupted' };
      if (result.authBlocked || result.authRequired) return { stop: 'auth_blocked' };
      if (result.quotaHit) return { stop: 'quota' };
      if (result.ok) { state.inFlight = null; return { text: result.text, stepDir }; }
      if (attempt === 1) return { stop: result.timedOut ? 'step_timeout' : 'step_failed' };
      if (!result.timedOut) {
        emit('run.step_retry', { step, delaySec: 30 }, `Retrying ${names[step]} in 30 seconds.`);
        await wait(Math.min(retryDelayMs, remaining()), signal);
      }
    }
  };

  state.status = 'running'; state.stopReason = null; delete state.error;
  const heartbeat = setInterval(() => { checkpoint().catch(error => { heartbeatError = error; }); }, 2000);
  heartbeat.unref();
  try {
    await checkpoint();
    emit('run.started', { runId: state.runId, branch: state.branch }, `Run ${state.runId} · Branch ${state.branch}`);
    while (true) {
      if (heartbeatError) throw heartbeatError;
      if (signal?.aborted) return await stop('interrupted');
      if (remaining() <= 0) return await stop('max_hours');
      const step = state.nextStep;
      if (step !== 'initialize') await gitops.assertBranch(workCwd, state.branch);
      if (step === 'initialize') {
        const limited = await boundary('initialize', 'start');
        if (limited) return await stop(limited);
        if (worktreeMode) {
          await gitops.git(cwd, ['rev-parse', '--verify', `${state.baseCommit}^{commit}`]);
          workCwd = await gitops.createWorktree(cwd, {
            branch: state.branch,
            worktreePath: state.worktreePath,
            baseCommit: state.baseCommit,
          });
          state.worktreeStatus = 'active';
          delete state.worktreeCleanupError;
          await record({ step: 'worktree', result: 'created', worktreePath: state.worktreePath, branch: state.branch });
          emit('run.worktree_ready', { worktreePath: state.worktreePath, branch: state.branch }, `Created an isolated worktree at ${state.worktreePath}.`);
        } else {
          const actual = await initializationBranch(cwd, state);
          if (actual !== state.branch) await gitops.createBranch(cwd, state.branch);
        }
        const stopped = await boundary('initialize', 'end');
        if (stopped) return await stop(stopped);
        state.nextStep = state.initialNextStep;
        delete state.initialNextStep;
        await checkpoint();
      } else if (step === 'design') {
        const result = await worker('design');
        if (result.stop) return await stop(result.stop);
        const designPath = path.join(runDir, 'design.md');
        let previousDesignText = null;
        try {
          previousDesignText = await readFile(designPath, 'utf8');
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (previousDesignText !== null) {
          const prevVersion = Number.isInteger(state.designVersion) && state.designVersion >= 1
            ? state.designVersion
            : 1;
          const prevRel = path.posix.join('design-history', `v${prevVersion}.md`);
          await mkdir(path.join(runDir, 'design-history'), { recursive: true });
          await writeFile(path.join(runDir, 'design-history', `v${prevVersion}.md`), previousDesignText, 'utf8');
          state.designVersion = prevVersion + 1;
          state.designRevisions ??= [];
          state.designRevisions.push({
            version: state.designVersion,
            previousPath: prevRel,
            feedback: state.pendingDesignFeedback ?? null,
            revisedAt: new Date().toISOString(),
          });
          delete state.pendingDesignFeedback;
        } else {
          state.designVersion = 1;
        }
        await writeFile(designPath, result.text, 'utf8');
        state.designUpdatedAt = new Date().toISOString();
        state.nextStep = sheet.flow.includes('approve') ? 'approve' : 'build';
        await checkpoint();
      } else if (step === 'approve') {
        state.nextStep = 'build';
        state.approvalStage = 'design';
        return await finish('waiting_approval');
      } else if (step === 'build') {
        if (sheet.stop_when.max_rounds !== null && state.round > sheet.stop_when.max_rounds) return await stop('max_rounds');
        current();
        state.roundBaseCommit ??= await gitops.head(workCwd);
        await checkpoint();
        const result = await worker('build');
        if (result.stop) return await stop(result.stop);
        state.nextStep = 'commit';
        await checkpoint();
      } else if (step === 'commit') {
        await gitops.assertBranch(workCwd, state.branch);
        const committed = await gitops.commitBuild(workCwd, state.round, { baseCommit: state.roundBaseCommit });
        Object.assign(current(), committed);
        state.stallCount = committed.changedFiles ? 0 : state.stallCount + 1;
        state.nextStep = sheet.flow.find(item => item?.loop)?.loop.includes('check') ? 'check' : 'review';
        await checkpoint();
        await record({ step: 'commit', result: 'ok', ...committed });
        emit('run.committed', { round: state.round, changedFiles: committed.changedFiles }, `Round ${state.round} committed · Files changed: ${committed.changedFiles}`);
        if (state.stallCount >= sheet.stop_when.stall_rounds) return await stop('stalled');
      } else if (step === 'check') {
        state.inFlight = { step: 'check', startedAt: new Date().toISOString() };
        await checkpoint();
        emit('run.check_start', { round: state.round }, `Round ${state.round} · Checks started`);
        const limited = await boundary('check', 'start');
        if (limited) return await stop(limited);
        const checkController = new AbortController();
        const forwardAbort = () => checkController.abort();
        signal?.addEventListener('abort', forwardAbort, { once: true });
        let budgetExpired = false;
        const checkBudget = setTimeout(() => { budgetExpired = true; checkController.abort(); }, Math.max(1, remaining()));
        let checks;
        try {
          if (signal?.aborted) checkController.abort();
          checks = await runChecks({ cwd: workCwd, repoRoot: cwd, checks: sheet.checks, runDir, round: state.round, signal: checkController.signal,
          timeoutMs: Math.max(1, Math.min(600_000, remaining())), playwrightLoader });
        } finally {
          clearTimeout(checkBudget);
          signal?.removeEventListener('abort', forwardAbort);
        }
        const stopped = await boundary('check', 'end');
        if (stopped || budgetExpired || checks.interrupted) return await stop(stopped ?? (budgetExpired ? 'max_hours' : 'interrupted'));
        Object.assign(current(), { checksPassed: checks.passed, checkPath: path.join(runDir, 'checks', `check-${state.round}.json`), screenshots: checks.screenshots });
        state.inFlight = null;
        state.nextStep = 'review';
        await checkpoint();
        await record({ step: 'check', result: checks.passed ? 'passed' : 'failed' });
        emit(
          'run.check_end',
          { round: state.round, passed: checks.passed, screenshots: checks.screenshots.filter(shot => shot.ok).length },
          `Round ${state.round} · Checks ${checks.passed ? 'passed' : 'failed'} · Screenshots: ${checks.screenshots.filter(shot => shot.ok).length}`,
        );
        for (const reason of new Set(checks.screenshots.filter(shot => !shot.ok).map(shot => shot.reason))) {
          emit('run.screenshot_note', { reason }, `Screenshot: ${reason}`);
        }
      } else if (step === 'review') {
        const diffPath = path.join(runDir, 'checks', `diff-${state.round}.patch`);
        await gitops.writeDiff(workCwd, state.baseCommit, diffPath, { artifactRoot: cwd });
        current().diffPath = diffPath;
        const result = await worker('review');
        if (result.stop) return await stop(result.stop);
        const reviewPath = path.join(runDir, 'reviews', `review-${state.round}.md`);
        await writeFile(reviewPath, result.text, 'utf8');
        current().reviewPath = reviewPath;
        state.nextStep = 'decide';
        await checkpoint();
      } else if (step === 'decide') {
        const round = current();
        const text = await readFile(round.reviewPath, 'utf8');
        const parsed = parseVerdict(text);
        round.malformed = parsed.malformed;
        round.verdict = parsed.verdict;
        round.modelVerdict = parsed.verdict;
        round.requiredFixes = requiredFixCount(text);
        // Re-deciding after a crash must not count the same review twice.
        state.malformedCount = 0;
        for (const reviewed of state.rounds.filter(item => item.n <= state.round).sort((a, b) => b.n - a.n)) {
          if (!reviewed.malformed) break;
          state.malformedCount += 1;
        }
        if (parsed.malformed) await record({ step: 'verdict', result: 'malformed', note: 'The previous review did not include a valid verdict.' });
        if (round.verdict === 'APPROVED' && round.checksPassed === false) {
          round.verdict = 'REVISE';
          round.checkOverride = true;
          await record({ step: 'verdict', result: 'check_override', note: 'The reviewer approved the changes, but checks failed.' });
        }
        await record({ step: 'verdict', result: round.verdict, malformed: parsed.malformed, requiredFixes: round.requiredFixes });
        emit(
          'run.verdict',
          { round: state.round, verdict: round.verdict, requiredFixes: round.requiredFixes },
          `Round ${state.round} · Review ${round.verdict} · Required fixes: ${round.requiredFixes}`,
        );
        const reason = round.verdict === 'BLOCKED' ? 'blocked' : state.malformedCount >= 2 ? 'review_malformed' : null;
        if (reason) {
          state.nextStep = 'build'; state.advanceOnResume = true;
          await checkpoint();
          return await stop(reason);
        }
        if (sheet.human_review) { state.nextStep = 'review_gate'; state.approvalStage = 'review'; }
        else if (round.verdict === 'APPROVED') state.nextStep = 'report';
        else { state.round += 1; state.roundBaseCommit = null; state.nextStep = 'build'; }
        await checkpoint();
      } else if (step === 'review_gate') {
        return await finish('waiting_approval');
      } else if (step === 'accept_review') {
        if (current().verdict === 'APPROVED' && current().checksPassed !== false) state.nextStep = 'report';
        else { state.round += 1; state.roundBaseCommit = null; state.nextStep = 'build'; }
        await checkpoint();
      } else if (step === 'report' || step === 'done') {
        state.nextStep = 'done';
        return await finish('approved');
      } else throw new Error(`Invalid nextStep "${step}" in the run record. Check state.json.`);
    }
  } catch (error) {
    state.error = error.message;
    return await finish('error', 'exception');
  } finally {
    clearInterval(heartbeat);
    await writes;
  }
}

export async function runTask(options) {
  const { cwd = process.cwd(), taskName, taskPath, isolation = 'worktree' } = options;
  if (!/^[\p{L}\p{N}_.-]+$/u.test(taskName ?? '') || ['.', '..'].includes(taskName)) throw new Error('Use letters, numbers, hyphens, underscores or periods in task names.');
  if (!['worktree', 'branch'].includes(isolation)) throw new Error('Set isolation to worktree or branch.');
  const source = await projectPath(cwd, taskPath ?? path.join('.crew', 'tasks', `${taskName}.yaml`));
  const release = await runlog.acquireLock(cwd);
  try {
    const sheet = options.sheet ? validateTaskSheet(options.sheet, { warn: options.log ?? console.warn }) : await loadTaskSheet(source);
    const combinedAttachments = normalizeAttachmentInputs([
      ...(sheet.attachments ?? []),
      ...(options.attachments ?? []),
    ]);
    await toolsReady(sheet);
    await gitops.preflight(cwd, { allowDirty: isolation === 'worktree' });
    const originalBranch = await gitops.currentBranch(cwd);
    const baseCommit = await gitops.head(cwd);
    const { runDir, state } = await runlog.createRun(cwd, taskName, source, sheet, {
      originalBranch, baseCommit, isolation, draft: options.sheet,
    });
    if (combinedAttachments.length) {
      state.attachments = await materializeAttachments({
        inputs: combinedAttachments,
        cwd,
        baseDir: runDir,
        relSubdir: 'attachments',
      });
      await runlog.saveState(runDir, state);
    }
    if (options.stashedUserChanges && (options.stashedUserChanges.stashTag || options.stashedUserChanges.stashCommit)) {
      state.stashedUserChanges = {
        files: Array.isArray(options.stashedUserChanges.files) ? options.stashedUserChanges.files : [],
        stashTag: options.stashedUserChanges.stashTag ?? null,
        stashCommit: options.stashedUserChanges.stashCommit ?? null,
        stashedAt: new Date().toISOString(),
        restoreStatus: 'stashed',
        restoredAt: null,
        restoreError: null,
      };
      await runlog.saveState(runDir, state);
    }
    await options.onCreated?.(state.runId, structuredClone(state), runDir);
    const webSearch = await resolveEngineWebSearch(options.webSearch);
    return await drive({ ...options, cwd, sheet, runDir, state, webSearch });
  } finally { await release(); }
}

export async function resumeRun(options = {}) {
  const { cwd = process.cwd(), runId, approve = false, extendHours = 0, revise, returnToOriginalBranch = false, allowDesignRevise = false, autoStash = false } = options;
  if (!Number.isFinite(extendHours) || extendHours < 0) throw new Error('Set --extend-hours to a positive number of hours.');
  if (revise !== undefined && (typeof revise !== 'string' || !revise.trim())) throw new Error('Enter feedback before requesting a revision.');
  const release = await runlog.acquireLock(cwd);
  try {
    const { state, runDir, taskPath } = await runlog.loadRun(cwd, runId);
    if (approve ? state.status !== 'waiting_approval' : !['stopped', 'running'].includes(state.status)) {
      throw new Error(approve ? 'This run is not awaiting approval. Check crew status.' : `Run status is ${state.status}. Check crew status for details. Run crew approve when approval is pending.`);
    }
    const stage = state.approvalStage ?? 'design';
    const validReviseStage = allowDesignRevise ? ['review', 'design'].includes(stage) : stage === 'review';
    if (revise !== undefined && (!approve || !validReviseStage)) {
      throw new Error('You can request revisions during review approval. Use crew approve for design approval.');
    }
    const sheet = await loadTaskSheet(taskPath);
    await toolsReady(sheet);
    const worktreeMode = isWorktreeRun(state);
    let workCwd = null;
    if (worktreeMode) {
      if (state.nextStep === 'initialize') {
        await gitops.git(cwd, ['rev-parse', '--verify', `${state.baseCommit}^{commit}`]);
      } else {
        workCwd = await gitops.ensureWorktree(cwd, {
          branch: state.branch,
          worktreePath: state.worktreePath,
          baseCommit: state.baseCommit,
        });
        state.worktreeStatus = 'active';
        delete state.worktreeCleanupError;
      }
    } else {
      if (returnToOriginalBranch && state.nextStep !== 'initialize' && state.branch && state.originalBranch && state.originalBranch !== 'HEAD') {
        let reStashed = null;
        try {
          const wt = await gitops.inspectWorktree(cwd);
          if (wt.branch === state.originalBranch) {
            if (wt.dirtyFiles.length === 0) {
              await gitops.switchBranch(cwd, state.branch);
            } else if (wt.hasCommit && (wt.userFiles.length === 0 || Boolean(state.stashedUserChanges) || autoStash)) {
              if (wt.crewFiles.length > 0) {
                await gitops.commitCrewFiles(cwd, 'crew: setup');
              }
              const wtAfterCrew = await gitops.inspectWorktree(cwd);
              if (wtAfterCrew.dirtyFiles.length > 0) {
                const stashed = await gitops.stashUserChanges(cwd);
                if (stashed.stashed) {
                  reStashed = {
                    files: stashed.files,
                    stashTag: stashed.stashTag ?? null,
                    stashCommit: stashed.stashCommit ?? null,
                    stashedAt: new Date().toISOString(),
                    restoreStatus: 'stashed',
                    restoredAt: null,
                    restoreError: null,
                  };
                }
              }
              await gitops.switchBranch(cwd, state.branch);
              if (reStashed) {
                state.stashedUserChanges = reStashed;
                await runlog.saveState(runDir, state);
                await runlog.event(runDir, { round: state.round, step: 'stash', result: 're_stashed', files: reStashed.files });
              }
            }
          }
        } catch {
          if (reStashed) {
            await gitops.popCrewStash(cwd, reStashed).catch(() => {});
          }
          /* let assertBranch report if unable */
        }
      }
      if (state.nextStep === 'initialize') await initializationBranch(cwd, state);
      else await gitops.assertBranch(cwd, state.branch);
    }
    if (approve) {
      if (stage === 'design' && revise !== undefined) {
        await writeFile(path.join(runDir, 'design-feedback.md'), `# Design feedback\n\n${revise.trim()}\n`, 'utf8');
        state.pendingDesignFeedback = revise.trim();
        state.nextStep = 'design';
      } else if (stage === 'review') {
        const reviewed = state.rounds.find(item => item.n === state.round);
        reviewed.humanVerdict = revise !== undefined ? 'REVISE' : 'CONFIRMED';
        if (revise !== undefined) {
          const round = reviewed;
          const feedback = await projectPath(cwd, path.join(runDir, 'reviews', `human-review-${state.round}.md`));
          round.modelReviewPath ??= round.reviewPath;
          await writeFile(feedback, `# Human review feedback\n\nModel review at \`${round.modelReviewPath}\`\n\n## Required fixes\n\n1. ${revise.trim()}\n\nVERDICT: REVISE\n`, 'utf8');
          round.reviewPath = feedback;
          round.verdict = 'REVISE';
          round.humanVerdict = 'REVISE';
          round.requiredFixes = Math.max(1, round.requiredFixes ?? 0);
        }
        state.nextStep = 'accept_review';
      }
      delete state.approvalStage;
    }
    if (extendHours) state.extendedHours = (state.extendedHours ?? 0) + extendHours;
    if (state.advanceOnResume) {
      state.round += 1;
      state.roundBaseCommit = null;
      delete state.advanceOnResume;
    }
    state.restoreBuild = state.nextStep === 'build' && Boolean(state.roundBaseCommit);
    state.status = 'running';
    await runlog.saveState(runDir, state);
    await runlog.event(runDir, { step: revise !== undefined ? (stage === 'design' ? 'design_revise' : 'human_revise') : approve ? 'approve' : 'resume', result: 'start', extendedHours: extendHours });
    const webSearch = await resolveEngineWebSearch(options.webSearch);
    return await drive({ ...options, cwd, workCwd, sheet, runDir, state, webSearch });
  } finally { await release(); }
}

export async function abandonRun({ cwd = process.cwd(), runId, returnToOriginalBranch = false } = {}) {
  const release = await runlog.acquireLock(cwd);
  try {
    const { state, runDir, taskPath } = await runlog.loadRun(cwd, runId);
    if (!['waiting_approval', 'stopped'].includes(state.status)) {
      const err = new Error(`Run status is ${state.status}. You can abandon a stopped run or a run awaiting approval.`);
      err.code = 'INVALID_RUN_STATE';
      throw err;
    }
    const sheet = await loadTaskSheet(taskPath, { warn: () => {} }).catch(() => ({ goal: state.task, review_checklist: [] }));
    state.status = 'stopped';
    state.stopReason = 'abandoned';
    state.inFlight = null;
    state.updatedAt = new Date().toISOString();
    delete state.approvalStage;
    if (isWorktreeRun(state)) {
      try {
        await gitops.removeWorktree(cwd, state.worktreePath, { runId: state.runId });
        state.worktreeStatus = 'removed';
        delete state.worktreeCleanupError;
        await runlog.event(runDir, { round: state.round, step: 'worktree', result: 'removed', worktreePath: state.worktreePath });
      } catch (error) {
        state.worktreeStatus = 'cleanup_failed';
        state.worktreeCleanupError = error.message;
        await runlog.event(runDir, { round: state.round, step: 'worktree', result: 'cleanup_failed', worktreePath: state.worktreePath, error: error.message });
      }
      await runlog.saveState(runDir, state);
      await runlog.event(runDir, { round: state.round, step: 'abandon', result: 'ok' });
      await writeReport({ runDir, state, sheet });
      return { state, runDir };
    }
    await runlog.saveState(runDir, state);
    await runlog.event(runDir, { round: state.round, step: 'abandon', result: 'ok' });
    await writeReport({ runDir, state, sheet });
    if (returnToOriginalBranch && state.branch && state.originalBranch && state.originalBranch !== 'HEAD') {
      const wt = await gitops.inspectWorktree(cwd);
      if (wt.branch === state.branch && wt.dirtyFiles.length === 0) {
        await gitops.switchBranch(cwd, state.originalBranch);
        await runlog.event(runDir, { round: state.round, step: 'branch', result: 'returned', branch: state.originalBranch });
      }
    }
    if (returnToOriginalBranch && state.stashedUserChanges?.restoreStatus === 'stashed') {
      const wtAfter = await gitops.inspectWorktree(cwd);
      const safeToRestore = !state.originalBranch || state.originalBranch === 'HEAD' || wtAfter.branch === state.originalBranch;
      if (safeToRestore) {
        try {
          const popped = await gitops.popCrewStash(cwd, state.stashedUserChanges);
          if (popped.restored || popped.missing) {
            state.stashedUserChanges = {
              ...state.stashedUserChanges,
              restoreStatus: 'restored',
              restoredAt: new Date().toISOString(),
              restoreError: null,
            };
            await runlog.saveState(runDir, state);
            await runlog.event(runDir, { round: state.round, step: 'stash', result: popped.missing ? 'missing' : 'restored' });
          } else if (popped.conflict) {
            state.stashedUserChanges = {
              ...state.stashedUserChanges,
              restoreStatus: 'conflict',
              restoreError: popped.error ?? 'stash pop conflict',
            };
            await runlog.saveState(runDir, state);
            await runlog.event(runDir, { round: state.round, step: 'stash', result: 'conflict', error: popped.error ?? null });
          }
        } catch (error) {
          state.stashedUserChanges = {
            ...state.stashedUserChanges,
            restoreStatus: 'conflict',
            restoreError: error.message,
          };
          await runlog.saveState(runDir, state);
        }
      }
    }
    return { state, runDir };
  } finally { await release(); }
}

export async function restoreRunStash({ cwd = process.cwd(), runId } = {}) {
  const release = await runlog.acquireLock(cwd);
  try {
    const { state, runDir } = await runlog.loadRun(cwd, runId);
    if (!state.stashedUserChanges) {
      const err = new Error('No stash is associated with this relay.');
      err.code = 'NO_STASH_RECORD';
      throw err;
    }
    if (['running', 'waiting_approval'].includes(state.status)) {
      const err = new Error('Wait for the relay to finish before restoring stashed files.');
      err.code = 'RELAY_IN_PROGRESS';
      throw err;
    }
    if (state.originalBranch && state.originalBranch !== 'HEAD') {
      const wt = await gitops.inspectWorktree(cwd);
      if (wt.branch !== state.originalBranch) {
        const err = new Error(`Switch back to the original branch ${state.originalBranch} before restoring the stash.`);
        err.code = 'INVALID_BRANCH';
        throw err;
      }
    }
    const popped = await gitops.popCrewStash(cwd, state.stashedUserChanges);
    if (popped.restored || popped.missing) {
      state.stashedUserChanges = {
        ...state.stashedUserChanges,
        restoreStatus: 'restored',
        restoredAt: new Date().toISOString(),
        restoreError: null,
      };
      state.updatedAt = new Date().toISOString();
      await runlog.saveState(runDir, state);
      await runlog.event(runDir, { round: state.round, step: 'stash', result: popped.missing ? 'missing' : 'restored', manual: true });
      return { state, result: popped };
    }
    state.stashedUserChanges = {
      ...state.stashedUserChanges,
      restoreStatus: 'conflict',
      restoreError: popped.error ?? 'stash pop conflict',
    };
    state.updatedAt = new Date().toISOString();
    await runlog.saveState(runDir, state);
    const err = new Error(popped.error || 'Restoring the stash caused a conflict. Save local changes to the affected files before retrying.');
    err.code = 'STASH_POP_CONFLICT';
    err.details = { files: state.stashedUserChanges.files, stashTag: state.stashedUserChanges.stashTag };
    throw err;
  } finally { await release(); }
}
